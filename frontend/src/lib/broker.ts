// Broker sync for the trade journal.
//
// The LuxAlgo broker SDK (MIT) signs requests with node:crypto and the brokers
// block browser calls, so it runs in the local bridge at
// `tools/broker-bridge` and this module only talks to that loopback server.
// No API key is ever stored here: the modal holds it for one call and sends it
// to the bridge, which forwards it to the broker and keeps nothing.
//
// This file also turns normalized broker fills into journal trades: fills are
// paired per symbol with FIFO matching, so one closed round trip becomes one
// `TradeExecution`. Each round trip gets a stable `externalId`, which is what
// stops a second sync from adding the same trade twice.

import { fetchWithTimeout } from "@/lib/api";
import { authHeaders } from "@/lib/apiAuth";
import { round2, type TradeExecution, type TradeSide } from "./journal";

export const BROKER_BRIDGE_URL: string =
  (import.meta.env.VITE_BROKER_BRIDGE_URL as string | undefined) ?? "http://127.0.0.1:8898";

export const BROKER_ACCOUNTS_KEY = "kova_broker_accounts";

export interface BrokerCredentialField {
  key: string;
  label: string;
  secret: boolean;
}

export interface BrokerInfo {
  id: string;
  displayName: string;
  supportsBars: boolean;
  readOnlySetup: string;
  credentials: BrokerCredentialField[];
}

export interface BrokerPosition {
  symbol: string;
  quantity: number;
  marketValue?: number;
  averageEntryPrice?: number;
  assetClass?: string;
}

export interface BrokerExecution {
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fee?: number;
  executedAt?: string;
  multiplier?: number;
  assetClass?: string;
  positionSide?: "long" | "short";
  positionEffect?: "open" | "close";
}

export interface BrokerAccount {
  id: string;
  name: string;
  currency: string;
  equity: number;
  cash?: number;
  environment?: "live" | "paper";
  positions: BrokerPosition[];
  trades: BrokerExecution[];
}

export interface BrokerSnapshot {
  broker: string;
  displayName: string;
  fetchedAt: string;
  accounts: BrokerAccount[];
}

export interface BrokerSyncRequest {
  broker: string;
  credentials: Record<string, string>;
  statementTimeZone?: string;
  historySince?: string;
}

/** Errors from the bridge carry a machine code and a message fit to show. */
export class BrokerBridgeError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = "BrokerBridgeError";
    this.code = code;
    this.status = status;
  }
}

const BRIDGE_TIMEOUT_MS = 50_000;

async function bridgeFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let reply: { ok: boolean; status: number; text: string };
  try {
    // Call the backend proxy, not the loopback bridge directly, so an offline
    // bridge does not produce a failed browser request and console error.
    reply = await fetchWithTimeout(
      `/api/journal/broker${path}`,
      {
        ...init,
        headers: { "content-type": "application/json", ...authHeaders(), ...(init?.headers ?? {}) },
      },
      BRIDGE_TIMEOUT_MS,
      async (response) => ({ ok: response.ok, status: response.status, text: await response.text() }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BrokerBridgeError(
        `The broker bridge did not answer within ${BRIDGE_TIMEOUT_MS / 1000} seconds. Check the bridge window for the broker error.`,
        "timeout",
        0,
      );
    }
    throw new BrokerBridgeError(
      `The local broker bridge is not running at ${BROKER_BRIDGE_URL}. Start it with "npm start" in tools/broker-bridge.`,
      "bridge_offline",
      0,
    );
  }
  let body: unknown = null;
  try {
    body = reply.text ? JSON.parse(reply.text) : null;
  } catch {
    throw new BrokerBridgeError("The broker bridge sent a reply that is not JSON.", "bad_reply", reply.status);
  }
  const error = (body as { ok?: boolean; connected?: boolean; error?: { code?: string; message?: string } } | null)?.error;
  if (!reply.ok || (body as { ok?: boolean } | null)?.ok === false || error) {
    const offline = (body as { connected?: boolean } | null)?.connected === false;
    throw new BrokerBridgeError(
      error?.message ?? `The broker bridge failed with HTTP ${reply.status}.`,
      error?.code ?? "bridge_error",
      offline ? 0 : reply.status,
    );
  }
  return body as T;
}

/** Every broker the SDK supports, with the exact credential fields each needs. */
export async function listBrokerOptions(): Promise<BrokerInfo[]> {
  const body = await bridgeFetch<{ brokers: BrokerInfo[] }>("/brokers");
  return body.brokers;
}

/** Fetch balances, open positions and recent executions. Read-only. */
export async function syncBroker(request: BrokerSyncRequest): Promise<BrokerSnapshot> {
  return bridgeFetch<BrokerSnapshot>("/sync", { method: "POST", body: JSON.stringify(request) });
}

// ── fills → journal trades ─────────────────────────────────────

const DAY_MS = 86_400_000;

function normalizeNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(8)) : Number.NaN;
}

function normalizeTime(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

/** Undated fills stay in broker order, just before now. */
function fallbackTime(order: number): string {
  return new Date(Date.now() - DAY_MS + order).toISOString();
}

/**
 * A fill's own identity. It does not use the fill's position in the broker's
 * list, so a reordered history still produces the same journal rows.
 */
function fillSignature(fill: BrokerExecution): string {
  return [
    String(fill.symbol ?? "").trim().toUpperCase(),
    String(fill.side ?? "").trim().toLowerCase(),
    normalizeNumber(fill.quantity),
    normalizeNumber(fill.price),
    normalizeTime(fill.executedAt) ?? "undated",
    fill.positionSide ?? "",
    fill.positionEffect ?? "",
  ].join("|");
}

/** FNV-1a: short, stable across runs, and good enough to key a row. */
function hashKey(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

interface Lot {
  quantity: number;
  price: number;
  fee: number;
  feePerUnit: number;
  time: string;
  side: 1 | -1;
  /** Stable identity of the opening fill. */
  key: string;
}

export interface RoundTripResult {
  trades: TradeExecution[];
  /** Fills that are still part of an open position, so they have no P&L yet. */
  openFills: number;
  /** Fills the broker sent without a usable timestamp. */
  undatedFills: number;
  /** Fills with a missing symbol, side, quantity or price. */
  invalidFills: number;
  /** Symbols on those unusable fills, for an inline warning. */
  invalidSymbols: string[];
  /** Close fills that had no matching open lot, so no trade could be built. */
  unmatchedCloses: number;
}

/**
 * Pair fills per symbol by first-in-first-out and emit one trade per closed
 * round trip. A buy that opens a position and the sell that closes it become a
 * LONG trade; a sell first becomes a SHORT trade. Anything still open is left
 * out of the journal and counted instead.
 */
export function buildRoundTrips(snapshot: BrokerSnapshot, account: BrokerAccount): RoundTripResult {
  const trades: TradeExecution[] = [];
  const lots = new Map<string, Lot[]>();
  const invalidSymbols = new Set<string>();
  let openFills = 0;
  let undatedFills = 0;
  let invalidFills = 0;
  let unmatchedCloses = 0;

  // Key each fill before sorting. Identical fills get an occurrence number, so
  // they stay distinct without depending on where the broker put them.
  const occurrences = new Map<string, number>();
  const prepared = account.trades.map((fill, order) => {
    const signature = fillSignature(fill);
    const occurrence = occurrences.get(signature) ?? 0;
    occurrences.set(signature, occurrence + 1);
    return {
      fill,
      order,
      key: `${signature}#${occurrence}`,
      time: normalizeTime(fill.executedAt) ?? fallbackTime(order),
    };
  });

  const ordered = prepared.sort((left, right) =>
    left.time === right.time ? left.order - right.order : left.time < right.time ? -1 : 1,
  );

  for (const { fill, key, time } of ordered) {
    const symbol = String(fill.symbol ?? "").trim().toUpperCase();
    const sideText = String(fill.side ?? "").trim().toLowerCase();
    const quantity = normalizeNumber(fill.quantity);
    const price = normalizeNumber(fill.price);
    const side: 1 | -1 | null = sideText === "buy" ? 1 : sideText === "sell" ? -1 : null;
    if (
      !symbol ||
      side === null ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      invalidFills += 1;
      if (symbol) invalidSymbols.add(symbol);
      continue;
    }
    if (!normalizeTime(fill.executedAt)) undatedFills += 1;

    const positionSide = String(fill.positionSide ?? "").trim().toLowerCase();
    const hedgeSide: 1 | -1 | null = positionSide === "long" ? 1 : positionSide === "short" ? -1 : null;
    const effect = String(fill.positionEffect ?? "").trim().toLowerCase();
    const queueKey = hedgeSide !== null ? `${symbol}|${hedgeSide === 1 ? "long" : "short"}` : symbol;
    const queue = lots.get(queueKey) ?? [];
    const fee = Number.isFinite(Number(fill.fee)) ? Number(fill.fee) : 0;
    const multiplier = Number.isFinite(Number(fill.multiplier)) && Number(fill.multiplier) ? Number(fill.multiplier) : 1;
    let remaining = quantity;

    if (effect !== "open") {
      while (remaining > 0 && queue.length > 0 && queue[0].side !== side) {
        const lot = queue[0];
        const matched = Math.min(remaining, lot.quantity);
        const openFee = round2(lot.feePerUnit * matched);
        const closeFee = round2((fee / quantity) * matched);
        const direction = lot.side;
        const pnl = round2((price - lot.price) * matched * direction * multiplier - openFee - closeFee);
        const tradeSide: TradeSide = direction === 1 ? "LONG" : "SHORT";
        const keyHash = hashKey(
          [snapshot.broker, account.id, symbol, tradeSide, lot.key, key, normalizeNumber(matched)].join("|"),
        );
        trades.push({
          id: `broker-${snapshot.broker}-${keyHash}`,
          externalId: `broker:${snapshot.broker}:${account.id}:${keyHash}`,
          symbol,
          side: tradeSide,
          entryPrice: round2(lot.price * 100) / 100,
          exitPrice: round2(price * 100) / 100,
          size: matched,
          fees: round2(openFee + closeFee),
          pnl,
          openedAt: lot.time,
          closedAt: time,
          setupTag: snapshot.displayName,
          notes: `Synced from ${snapshot.displayName} · ${account.name}`,
        });

        lot.quantity -= matched;
        lot.fee -= openFee;
        remaining -= matched;
        if (lot.quantity <= 0.0000001) queue.shift();
      }
    }

    if (remaining > 0) {
      if (effect === "close") {
        unmatchedCloses += 1;
      } else {
        queue.push({
          quantity: remaining,
          price,
          fee: round2((fee / quantity) * remaining),
          feePerUnit: quantity > 0 ? fee / quantity : 0,
          time,
          side,
          key,
        });
      }
    }
    lots.set(queueKey, queue);
  }

  for (const queue of lots.values()) {
    for (const lot of queue) {
      if (lot.quantity > 0.0000001) openFills += 1;
    }
  }

  trades.sort((left, right) => (left.closedAt < right.closedAt ? -1 : left.closedAt > right.closedAt ? 1 : 0));
  return { trades, openFills, undatedFills, invalidFills, invalidSymbols: [...invalidSymbols].sort(), unmatchedCloses };
}

// ── saved accounts for the Account Holdings page ───────────────

export interface SavedBrokerAccount {
  broker: string;
  displayName: string;
  fetchedAt: string;
  account: BrokerAccount;
}

/** Merge fresh accounts into the saved list, keyed by broker + account id. */
export function mergeSavedAccounts(
  existing: SavedBrokerAccount[],
  snapshot: BrokerSnapshot,
): SavedBrokerAccount[] {
  const next = [...existing];
  for (const account of snapshot.accounts) {
    const key = `${snapshot.broker}:${account.id}`;
    const entry: SavedBrokerAccount = {
      broker: snapshot.broker,
      displayName: snapshot.displayName,
      fetchedAt: snapshot.fetchedAt,
      account,
    };
    const index = next.findIndex((saved) => `${saved.broker}:${saved.account.id}` === key);
    if (index >= 0) next[index] = entry;
    else next.push(entry);
  }
  return next;
}

export function loadSavedAccounts(): SavedBrokerAccount[] {
  try {
    const raw = localStorage.getItem(BROKER_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is SavedBrokerAccount =>
        Boolean(entry) && typeof entry === "object" && Array.isArray((entry as SavedBrokerAccount).account?.positions),
    );
  } catch {
    return [];
  }
}

export function saveSavedAccounts(accounts: SavedBrokerAccount[]): void {
  try {
    localStorage.setItem(BROKER_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // Storage full or blocked: the journal still holds the synced trades.
  }
}

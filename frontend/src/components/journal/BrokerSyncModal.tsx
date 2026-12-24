import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, ShieldCheck, X } from "lucide-react";
import {
  BrokerBridgeError,
  buildRoundTrips,
  listBrokerOptions,
  syncBroker,
  type BrokerAccount,
  type BrokerInfo,
  type BrokerSnapshot,
} from "@/lib/broker";
import type { TradeExecution } from "@/lib/journal";

// Same fixed palette as the journal: the modal must read the same in both app
// themes, and a broker secret field must never look like an ordinary input.
const CARD = "#0B0B0D";
const INPUT = "#141418";
const BORDER = "#232329";
const TEXT = "#F5F5F7";
const MUTED = "#8E8E95";
const RED = "#F87171";
const BLUE = "#38BDF8";
const GREEN = "#22C55E";
const AMBER = "#F59E0B";

export interface BrokerSyncOutcome {
  snapshot: BrokerSnapshot;
  trades: TradeExecution[];
  openFills: number;
  undatedFills: number;
  invalidFills: number;
  invalidSymbols: string[];
  unmatchedCloses: number;
}

interface Props {
  onClose: () => void;
  /** Applies the trades and answers how many were new and how many already existed. */
  onSynced: (outcome: BrokerSyncOutcome) => { added: number; skipped: number };
}

function money(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function accountTrades(account: BrokerAccount): number {
  return account.trades.length;
}

export function BrokerSyncModal({ onClose, onSynced }: Props) {
  const [brokers, setBrokers] = useState<BrokerInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [brokerId, setBrokerId] = useState("");
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<BrokerSyncOutcome | null>(null);
  const [applied, setApplied] = useState<{ added: number; skipped: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    listBrokerOptions()
      .then((list) => {
        if (!active) return;
        setBrokers(list);
        setBrokerId((current) => current || list[0]?.id || "");
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setLoadError(cause instanceof Error ? cause.message : "Could not load the broker list.");
      });
    return () => {
      active = false;
    };
  }, []);

  const broker = useMemo(() => brokers?.find((item) => item.id === brokerId) ?? null, [brokers, brokerId]);

  function pickBroker(id: string) {
    setBrokerId(id);
    setCredentials({});
    setError(null);
    setOutcome(null);
    setApplied(null);
  }

  async function runSync() {
    if (!broker) return;
    const missing = broker.credentials.filter((field) => !(credentials[field.key] ?? "").trim());
    if (missing.length) {
      setError(`Enter ${missing.map((field) => field.label).join(" and ")} first.`);
      return;
    }
    setBusy(true);
    setError(null);
    setOutcome(null);
    setApplied(null);
    try {
      const snapshot = await syncBroker({ broker: broker.id, credentials });
      const trades: TradeExecution[] = [];
      const invalidSymbols = new Set<string>();
      let openFills = 0;
      let undatedFills = 0;
      let invalidFills = 0;
      let unmatchedCloses = 0;
      for (const account of snapshot.accounts) {
        const result = buildRoundTrips(snapshot, account);
        trades.push(...result.trades);
        openFills += result.openFills;
        undatedFills += result.undatedFills;
        invalidFills += result.invalidFills;
        unmatchedCloses += result.unmatchedCloses;
        for (const symbol of result.invalidSymbols) invalidSymbols.add(symbol);
      }
      const next: BrokerSyncOutcome = {
        snapshot,
        trades,
        openFills,
        undatedFills,
        invalidFills,
        invalidSymbols: [...invalidSymbols].sort(),
        unmatchedCloses,
      };
      setOutcome(next);
      setApplied(onSynced(next));
    } catch (cause) {
      if (cause instanceof BrokerBridgeError) {
        setError(cause.message);
      } else {
        setError(cause instanceof Error ? cause.message : "The sync failed.");
      }
    } finally {
      setBusy(false);
      // The secret never stays in this component after the attempt.
      setCredentials((current) => Object.fromEntries(Object.keys(current).map((key) => [key, ""])));
    }
  }

  const totals = useMemo(() => {
    if (!outcome) return null;
    return outcome.snapshot.accounts.reduce(
      (sum, account) => ({
        equity: sum.equity + account.equity,
        positions: sum.positions + account.positions.length,
        executions: sum.executions + accountTrades(account),
      }),
      { equity: 0, positions: 0, executions: 0 },
    );
  }, [outcome]);

  return (
    <motion.div
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        backgroundColor: "rgba(0,0,0,0.78)",
        backdropFilter: "blur(2px)",
      }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="broker-sync-title"
        initial={{ opacity: 0, scale: 0.97, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 6 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
        style={{
          width: "100%",
          maxWidth: 640,
          maxHeight: "90vh",
          overflowY: "auto",
          background: CARD,
          border: `1px solid ${BORDER}`,
          borderRadius: 14,
          color: TEXT,
        }}
      >
        <header style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: "16px 18px", borderBottom: `1px solid ${BORDER}` }}>
          <div>
            <h2 id="broker-sync-title" style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
              Sync broker
            </h2>
            <p style={{ margin: "4px 0 0", fontSize: 12, color: MUTED }}>
              Read-only history import. Keys go to your local bridge only, and are not stored.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{ background: "transparent", border: "none", color: MUTED, cursor: "pointer", padding: 4 }}
          >
            <X size={18} />
          </button>
        </header>

        <div style={{ padding: 18, display: "grid", gap: 14 }}>
          {loadError ? (
            <div role="alert" style={{ display: "flex", gap: 8, background: "rgba(229,9,20,0.08)", border: `1px solid rgba(229,9,20,0.4)`, borderRadius: 8, padding: 12, fontSize: 12 }}>
              <AlertTriangle size={15} style={{ color: RED, flexShrink: 0, marginTop: 1 }} />
              <span>{loadError}</span>
            </div>
          ) : null}

          <label style={{ display: "block" }}>
            <span style={{ display: "block", fontSize: 11, color: MUTED, textTransform: "uppercase", letterSpacing: 0.4 }}>
              Broker
            </span>
            {brokers === null && !loadError ? (
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 12, color: MUTED }}>
                <Loader2 size={14} className="animate-spin" /> Loading brokers from the local bridge…
              </div>
            ) : (
              <select
                value={brokerId}
                onChange={(event) => pickBroker(event.target.value)}
                style={{
                  width: "100%",
                  marginTop: 6,
                  background: INPUT,
                  border: `1px solid ${BORDER}`,
                  borderRadius: 8,
                  color: TEXT,
                  padding: "9px 10px",
                  fontSize: 13,
                }}
              >
                {(brokers ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.displayName}
                  </option>
                ))}
              </select>
            )}
          </label>

          {broker ? (
            <p style={{ margin: 0, fontSize: 11, color: MUTED }}>{broker.readOnlySetup}</p>
          ) : null}

          <p style={{ margin: 0, fontSize: 11, color: MUTED }}>
            Paper or read-only keys are the default choice. The keys decide which account is read; the bridge cannot
            place, change or cancel an order.
          </p>

          {broker?.credentials.map((field) => (
            <label key={field.key} style={{ display: "block" }}>
              <span style={{ display: "block", fontSize: 11, color: MUTED, textTransform: "uppercase", letterSpacing: 0.4 }}>
                {field.label}
              </span>
              <span style={{ position: "relative", display: "block", marginTop: 6 }}>
                <KeyRound
                  size={14}
                  style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: MUTED }}
                />
                <input
                  type={field.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  value={credentials[field.key] ?? ""}
                  placeholder={field.secret ? "••••••••" : ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    setCredentials((current) => ({ ...current, [field.key]: value }));
                  }}
                  style={{
                    width: "100%",
                    background: INPUT,
                    border: `1px solid ${BORDER}`,
                    borderRadius: 8,
                    color: TEXT,
                    padding: "9px 10px 9px 32px",
                    fontSize: 13,
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                  }}
                />
              </span>
            </label>
          ))}

          {error ? (
            <div role="alert" style={{ display: "flex", gap: 8, background: "rgba(229,9,20,0.08)", border: `1px solid rgba(229,9,20,0.4)`, borderRadius: 8, padding: 12, fontSize: 12, color: "#FFB4B8" }}>
              <AlertTriangle size={15} style={{ color: RED, flexShrink: 0, marginTop: 1 }} />
              <span>{error}</span>
            </div>
          ) : null}

          {outcome && totals ? (
            <div style={{ background: INPUT, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: GREEN }}>
                <CheckCircle2 size={15} /> Connected to {outcome.snapshot.displayName}
              </div>
              <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", marginTop: 10 }}>
                {[
                  ["Equity", money(totals.equity, outcome.snapshot.accounts[0]?.currency ?? "USD")],
                  ["Accounts", String(outcome.snapshot.accounts.length)],
                  ["Open positions", String(totals.positions)],
                  ["Executions", String(totals.executions)],
                  ["Journal trades", String(outcome.trades.length)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div style={{ fontSize: 10, color: MUTED, textTransform: "uppercase", letterSpacing: 0.4 }}>{label}</div>
                    <div style={{ marginTop: 2, fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 15 }}>{value}</div>
                  </div>
                ))}
              </div>
              {applied ? (
                <p style={{ margin: "10px 0 0", fontSize: 12, color: applied.added ? GREEN : MUTED }}>
                  {outcome.trades.length === 0
                    ? "No closed round trips in this history window."
                    : applied.added
                      ? `${applied.added} trade${applied.added === 1 ? "" : "s"} added to the journal${applied.skipped ? `, ${applied.skipped} already there` : ""}.`
                      : `No new trades: all ${outcome.trades.length} are already in the journal.`}
                </p>
              ) : null}
              {outcome.openFills > 0 ? (
                <p style={{ margin: "10px 0 0", fontSize: 11, color: MUTED }}>
                  {outcome.openFills} fill{outcome.openFills === 1 ? "" : "s"} belong to positions that are still open, so
                  they are not journal trades yet.
                </p>
              ) : null}
              {outcome.unmatchedCloses > 0 ? (
                <p style={{ margin: "10px 0 0", fontSize: 11, color: MUTED }}>
                  {outcome.unmatchedCloses} close fill{outcome.unmatchedCloses === 1 ? "" : "s"} had no matching open
                  position in this history window, so no trade was created for them.
                </p>
              ) : null}
              {outcome.undatedFills > 0 ? (
                <p style={{ margin: "6px 0 0", fontSize: 11, color: MUTED }}>
                  {outcome.undatedFills} fill{outcome.undatedFills === 1 ? "" : "s"} came without a timestamp; they are placed
                  at the end of the series.
                </p>
              ) : null}
              {outcome.invalidFills > 0 ? (
                <div
                  role="alert"
                  style={{
                    display: "flex",
                    gap: 8,
                    marginTop: 10,
                    background: "rgba(245,158,11,0.08)",
                    border: "1px solid rgba(245,158,11,0.4)",
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 11,
                    color: "#FCD34D",
                  }}
                >
                  <AlertTriangle size={14} style={{ color: AMBER, flexShrink: 0, marginTop: 1 }} />
                  <span>
                    {outcome.invalidFills} fill{outcome.invalidFills === 1 ? "" : "s"} skipped: the broker sent a symbol or
                    value the journal cannot use
                    {outcome.invalidSymbols.length
                      ? ` (${outcome.invalidSymbols.slice(0, 5).join(", ")}${outcome.invalidSymbols.length > 5 ? ", …" : ""})`
                      : ""}
                    .
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}

          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: MUTED }}>
              <ShieldCheck size={13} style={{ color: BLUE }} /> Read-only access
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={onClose}
                style={{ background: "transparent", border: `1px solid ${BORDER}`, borderRadius: 8, color: MUTED, padding: "9px 14px", fontSize: 12, cursor: "pointer" }}
              >
                {outcome ? "Close" : "Cancel"}
              </button>
              <motion.button
                type="button"
                onClick={runSync}
                disabled={busy || !broker}
                whileHover={busy || !broker ? undefined : { y: -1 }}
                whileTap={busy || !broker ? undefined : { scale: 0.97 }}
                transition={{ duration: 0.16 }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  background: BLUE,
                  border: "none",
                  borderRadius: 8,
                  color: "#000000",
                  padding: "9px 14px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: busy ? "wait" : "pointer",
                  opacity: busy || !broker ? 0.7 : 1,
                }}
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : null}
                {busy ? "Testing connection…" : "Test Connection & Sync Trades"}
              </motion.button>
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

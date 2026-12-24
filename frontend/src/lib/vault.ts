/**
 * Quant Trading Vault types and display helpers.
 *
 * Mirrors the JSON shapes returned by `agent/src/api/vault_routes.py`:
 * `/vault/coverage`, `/vault/strategies`, `/vault/strategies/{id}`,
 * `/vault/strategies/{id}/engine` and `/vault/strategies/{id}/validate`.
 */

export type VaultStatus = "translated" | "unsupported" | "not_portable" | "unknown";

export interface VaultBacktestExchange {
  eid?: string;
  currency?: string;
}

export interface VaultBacktest {
  start?: string;
  end?: string;
  period?: string;
  base_period?: string;
  exchanges?: VaultBacktestExchange[];
  args?: unknown[];
}

export interface VaultStrategySummary {
  id: string;
  slug?: string;
  name: string;
  author?: string;
  language: string;
  description?: string;
  arguments?: unknown[];
  backtest?: VaultBacktest | null;
  indicators?: string[];
  source_lines?: number;
  content_hash?: string;
  detail_url?: string;
  last_modified?: string;
  description_truncated?: boolean;
  status: VaultStatus | string;
  reason_code?: string | null;
  reason?: string | null;
}

export interface VaultInput {
  name?: string;
  param?: string;
  kind?: string;
  title?: string;
  type?: string;
  default?: unknown;
  defval?: unknown;
  [key: string]: unknown;
}

export interface VaultPortEntry {
  slug?: string;
  name?: string;
  language?: string;
  status?: string;
  reason_code?: string | null;
  reason?: string | null;
  template?: string | null;
  inputs?: VaultInput[];
  decl?: Record<string, unknown>;
  warnings?: string[];
  engine_hash?: string;
  engine_lines?: number;
  params?: Record<string, unknown>;
}

export interface VaultStrategyDetail extends VaultStrategySummary {
  source?: string;
  source_lines: number;
  port?: VaultPortEntry;
  spec_hash?: string;
  source_path?: string;
  extra?: Record<string, unknown>;
}

export interface VaultCoverage {
  vault: { repo?: string; commit?: string; license?: string } | null;
  total: number;
  summary: {
    vault_commit?: string;
    total?: number;
    status_counts?: Record<string, number>;
    reason_counts?: Record<string, number>;
    template_counts?: Record<string, number>;
    language_status?: Record<string, Record<string, number>>;
    [key: string]: unknown;
  };
  status_counts: Record<string, number>;
  reason_counts: Record<string, number>;
  languages: string[];
  top_authors: Array<{ author: string; count: number }>;
  top_indicators: Array<{ indicator: string; count: number }>;
}

export interface VaultSearchResponse {
  total: number;
  count: number;
  offset: number;
  items: VaultStrategySummary[];
}

export interface VaultSearchParams {
  q?: string;
  language?: string;
  author?: string;
  indicator?: string;
  status?: string;
  reason_code?: string;
  limit?: number;
  offset?: number;
}

export interface VaultEngineResponse {
  id: string;
  slug?: string;
  name: string;
  author?: string;
  language: string;
  status: string;
  template?: string | null;
  params?: Record<string, unknown>;
  inputs?: VaultInput[];
  decl?: Record<string, unknown>;
  warnings?: string[];
  engine_source: string;
  engine_hash: string;
  engine_lines: number;
  backtest?: VaultBacktest | null;
  arguments?: unknown[];
  indicators?: string[];
  detail_url?: string;
  description?: string;
  source_lines?: number;
}

export interface VaultValidationResponse {
  id: string;
  name?: string;
  language?: string;
  template?: string;
  ok: boolean;
  syntax_ok?: boolean;
  ast_guard_ok?: boolean;
  load_ok?: boolean;
  contract_ok?: boolean;
  signal_changes?: number;
  nonzero_bars?: number;
  error?: string | null;
}

export const VAULT_STATUSES: readonly VaultStatus[] = [
  "translated",
  "unsupported",
  "not_portable",
];

export function vaultStatusKey(status: string): string {
  return (VAULT_STATUSES as readonly string[]).includes(status)
    ? `strategies.vault.status.${status}`
    : "strategies.vault.status.unknown";
}

export type VaultTone = "positive" | "warning" | "muted";

export function vaultStatusTone(status: string): VaultTone {
  if (status === "translated") return "positive";
  if (status === "unsupported") return "warning";
  return "muted";
}

const LANGUAGE_LABELS: Record<string, string> = {
  PineScript: "Pine Script",
  javascript: "JavaScript",
  python: "Python",
  cpp: "C++",
  MyLanguage: "MyLanguage",
};

export function vaultLanguageLabel(language: string): string {
  return LANGUAGE_LABELS[language] ?? language;
}

const REASON_LABELS: Record<string, string> = {
  multi_timeframe_security: "Multi-timeframe request.security",
  fmz_account_tool: "FMZ account/order tool",
  fmz_ticker_bot: "FMZ ticker bot",
  fmz_http_tool: "FMZ HTTP tool",
  barstate_islast: "barstate.islast",
  fmz_exchange_bot: "FMZ exchange bot",
  fmz_grid: "FMZ grid bot",
  mylanguage_proprietary: "MyLanguage proprietary",
  unknown_function: "Unknown function",
  fmz_unrecognized_pattern: "FMZ unrecognized pattern",
  fmz_arbitrage: "FMZ arbitrage",
  fmz_indicator_only: "FMZ indicator only",
  fmz_martingale: "FMZ martingale",
  fmz_websocket: "FMZ websocket",
  ticker_functions: "Ticker functions",
  parse_error: "Parse error",
  nondeterministic_random: "Nondeterministic random",
  cpp_low_latency: "C++ low latency",
  indicator_only: "Indicator only",
  strategy_risk_rules: "Strategy risk rules",
  fmz_unresolved_parameters: "FMZ unresolved parameters",
  imports: "Imports",
  no_strategy_entries: "No strategy entries",
  unsupported_strategy_api: "Unsupported strategy API",
};

export function vaultReasonLabel(code: string): string {
  const known = REASON_LABELS[code];
  if (known) return known;
  const words = code.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

export function formatVaultCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}

/** Strip markdown decoration from a vault description so it reads as plain prose. */
export function stripVaultMarkdown(description: string | null | undefined): string {
  if (!description) return "";
  return description
    .replace(/\r\n/g, "\n")
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s{0,3}[-*_]{3,}\s*$/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const GENERIC_HEADINGS = new Set([
  "overview",
  "introduction",
  "description",
  "summary",
  "strategy overview",
  "strategy description",
  "details",
  "background",
  "how it works",
  "strategy logic",
  "logic",
  "rules",
  "idea",
  "concept",
  "about",
  "strategy",
  "strategy idea",
]);

function normalizeHeading(value: string): string {
  return value.toLowerCase().replace(/[:.]+$/g, "").trim();
}

export interface VaultDescriptionBlock {
  heading: boolean;
  text: string;
}

/** Split a vault markdown description into heading and paragraph blocks. */
export function vaultDescriptionBlocks(
  description: string | null | undefined,
): VaultDescriptionBlock[] {
  if (!description) return [];
  const lines = description.replace(/\r\n/g, "\n").split("\n");
  const blocks: VaultDescriptionBlock[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length === 0) return;
    const text = stripVaultMarkdown(paragraph.join("\n")).replace(/\s+/g, " ").trim();
    paragraph = [];
    if (text) blocks.push({ heading: false, text });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      flush();
      const text = stripVaultMarkdown(trimmed).replace(/\s+/g, " ").trim();
      if (text) blocks.push({ heading: true, text });
      continue;
    }
    if (/^!\[[^\]]*\]\([^)]*\)$/.test(trimmed) || /^```/.test(trimmed)) {
      flush();
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  return blocks;
}

/** First meaningful paragraph of a vault description, used for list rows. */
export function vaultDescriptionPreview(description: string | null | undefined): string {
  const blocks = vaultDescriptionBlocks(description);
  const meaningful = blocks.find(
    (block) =>
      !block.heading &&
      !GENERIC_HEADINGS.has(normalizeHeading(block.text)) &&
      block.text.length >= 16,
  );
  const fallback = blocks.find((block) => !block.heading);
  return (meaningful ?? fallback)?.text.slice(0, 240) ?? "";
}

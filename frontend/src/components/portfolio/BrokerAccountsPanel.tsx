import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { Link2, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import {
  loadSavedAccounts,
  saveSavedAccounts,
  type SavedBrokerAccount,
} from "@/lib/broker";

// Accounts that came from a `/journal` broker sync. The local broker bridge is
// read-only and stores nothing, so this panel reads the snapshot the journal
// saved in local storage. Fixed black palette: it belongs to the journal, not
// to the light/dark app chrome.
const CARD = "#0B0B0D";
const INPUT = "#141418";
const BORDER = "#232329";
const TEXT = "#F5F5F7";
const MUTED = "#8E8E95";
const BLUE = "#38BDF8";
const GREEN = "#22C55E";
const RED = "#F87171";

function money(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function when(iso: string): string {
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : iso;
}

export function BrokerAccountsPanel() {
  const [accounts, setAccounts] = useState<SavedBrokerAccount[]>(() => loadSavedAccounts());

  useEffect(() => {
    setAccounts(loadSavedAccounts());
  }, []);

  const total = useMemo(() => accounts.reduce((sum, entry) => sum + (entry.account.equity || 0), 0), [accounts]);

  if (!accounts.length) return null;

  const primary = accounts[0]?.account.currency ?? "USD";

  return (
    <section
      style={{
        background: CARD,
        border: `1px solid ${BORDER}`,
        borderRadius: 12,
        color: TEXT,
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "14px 16px", borderBottom: `1px solid ${BORDER}` }}>
        <div>
          <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600 }}>
            <Link2 size={15} style={{ color: BLUE }} />
            Broker-linked accounts
          </h2>
          <p style={{ margin: "3px 0 0", fontSize: 11, color: MUTED }}>
            Read-only snapshots from the trade journal sync. Keys are never stored.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 15 }}>
            {money(total, primary)}
          </span>
          <Link
            to="/journal"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              border: `1px solid ${BLUE}`,
              borderRadius: 8,
              color: BLUE,
              padding: "6px 10px",
              fontSize: 12,
              textDecoration: "none",
            }}
          >
            <RefreshCw size={13} /> Sync again
          </Link>
        </div>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", minWidth: 680, borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ textAlign: "left", color: MUTED, fontSize: 10, textTransform: "uppercase", letterSpacing: 0.6 }}>
              <th style={{ padding: "8px 16px", fontWeight: 500 }}>Broker</th>
              <th style={{ padding: "8px 12px", fontWeight: 500 }}>Account</th>
              <th style={{ padding: "8px 12px", fontWeight: 500 }}>Mode</th>
              <th style={{ padding: "8px 12px", fontWeight: 500, textAlign: "right" }}>Equity</th>
              <th style={{ padding: "8px 12px", fontWeight: 500, textAlign: "right" }}>Cash</th>
              <th style={{ padding: "8px 12px", fontWeight: 500, textAlign: "right" }}>Positions</th>
              <th style={{ padding: "8px 12px", fontWeight: 500 }}>Synced</th>
              <th style={{ padding: "8px 12px" }} />
            </tr>
          </thead>
          <tbody>
            {accounts.map((entry) => {
              const account = entry.account;
              return (
                <tr key={`${entry.broker}:${account.id}`} style={{ borderTop: `1px solid ${BORDER}` }}>
                  <td style={{ padding: "9px 16px", fontWeight: 500 }}>{entry.displayName}</td>
                  <td style={{ padding: "9px 12px", color: MUTED }}>{account.name}</td>
                  <td style={{ padding: "9px 12px" }}>
                    <span
                      style={{
                        border: `1px solid ${account.environment === "live" ? "rgba(229,9,20,0.5)" : "rgba(34,197,94,0.45)"}`,
                        borderRadius: 5,
                        padding: "1px 6px",
                        fontSize: 10,
                        color: account.environment === "live" ? RED : GREEN,
                      }}
                    >
                      {account.environment ?? "unknown"}
                    </span>
                  </td>
                  <td style={{ padding: "9px 12px", textAlign: "right", fontFamily: "'JetBrains Mono', ui-monospace, monospace" }}>
                    {money(account.equity, account.currency)}
                  </td>
                  <td style={{ padding: "9px 12px", textAlign: "right", fontFamily: "'JetBrains Mono', ui-monospace, monospace", color: MUTED }}>
                    {account.cash == null ? "—" : money(account.cash, account.currency)}
                  </td>
                  <td style={{ padding: "9px 12px", textAlign: "right", fontFamily: "'JetBrains Mono', ui-monospace, monospace" }}>
                    {account.positions.length}
                  </td>
                  <td style={{ padding: "9px 12px", color: MUTED }}>{when(entry.fetchedAt)}</td>
                  <td style={{ padding: "9px 12px", textAlign: "right" }}>
                    <button
                      type="button"
                      aria-label={`Remove ${entry.displayName} ${account.name}`}
                      onClick={() => {
                        const next = accounts.filter(
                          (item) => !(item.broker === entry.broker && item.account.id === account.id),
                        );
                        setAccounts(next);
                        saveSavedAccounts(next);
                      }}
                      style={{
                        display: "inline-flex",
                        background: INPUT,
                        border: `1px solid ${BORDER}`,
                        borderRadius: 6,
                        color: MUTED,
                        padding: 5,
                        cursor: "pointer",
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p style={{ margin: 0, display: "flex", alignItems: "center", gap: 6, padding: "10px 16px", fontSize: 11, color: MUTED, borderTop: `1px solid ${BORDER}` }}>
        <ShieldCheck size={13} style={{ color: BLUE }} />
        Holdings are read through the local broker bridge. Removing a row here does not touch synced journal trades.
      </p>
    </section>
  );
}

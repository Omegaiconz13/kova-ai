import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Plus, Save, Settings2, Trash2, X } from "lucide-react";
import { ExtraEtfImport } from "@/components/portfolio/ExtraEtfImport";
import { ConnectionCenter } from "@/components/portfolio/ConnectionCenter";
import { BrokerConnectForm } from "@/components/portfolio/BrokerConnectForm";
import {
  api,
  type ConnectionsResponse,
  type LocalConnection,
  type PortfolioSettings,
  type PortfolioSourceCatalogItem,
  type PortfolioSourceSettings,
} from "@/lib/api";

interface Props {
  open: boolean;
  settings: PortfolioSettings | null;
  catalog: PortfolioSourceCatalogItem[];
  saving: boolean;
  onClose: () => void;
  onSave: (settings: PortfolioSettings) => Promise<void>;
  onConnectionsChanged: () => Promise<void>;
}

const fieldClass = "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

/**
 * Drawer that edits which local read-only connections feed the portfolio and
 * how they are displayed. A broker can be connected right here, in this one
 * drawer; the connection center stays available for testing and advanced
 * settings. It never collects or stores credentials itself.
 */
export function PortfolioSourceEditor({ open, settings, catalog, saving, onClose, onSave, onConnectionsChanged }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<PortfolioSettings | null>(settings);
  const [connectionCenterOpen, setConnectionCenterOpen] = useState(false);
  const [connections, setConnections] = useState<ConnectionsResponse | null>(null);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && settings && !wasOpen.current) {
      setDraft({ ...settings, sources: settings.sources.map((source) => ({ ...source })) });
    }
    wasOpen.current = open;
  }, [open, settings]);

  const loadConnections = useCallback(async () => {
    try {
      setConnectionsError(null);
      setConnections(await api.getConnections());
    } catch (reason) {
      setConnectionsError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => {
    if (!open || connectionCenterOpen) return;
    void loadConnections();
  }, [open, connectionCenterOpen, loadConnections]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open, onClose]);

  const unused = useMemo(() => {
    const selected = new Set(draft?.sources.map((source) => source.connection_id) ?? []);
    const rows: Array<{ id: string; label: string; connector: string; environment: string; kind: "connection" | "extraetf" }> = catalog
      .filter((item) => !selected.has(item.connection_id))
      .map((item) => ({ id: item.connection_id, label: item.label, connector: item.connector, environment: item.environment, kind: item.source_kind === "extraetf" ? "extraetf" : "connection" }));
    for (const connection of connections?.connections ?? []) {
      if (selected.has(connection.id) || rows.some((row) => row.id === connection.id)) continue;
      if (connection.portfolio_eligible === false) continue;
      rows.push({ id: connection.id, label: connection.label, connector: connection.connector, environment: connection.environment, kind: "connection" });
    }
    return rows;
  }, [catalog, connections, draft]);

  if (!open || !draft) return null;

  const updateSource = (index: number, update: Partial<PortfolioSourceSettings>) => {
    setDraft((current) => current && ({
      ...current,
      sources: current.sources.map((source, sourceIndex) => sourceIndex === index ? { ...source, ...update } : source),
    }));
  };

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= draft.sources.length) return;
    const sources = [...draft.sources];
    [sources[index], sources[target]] = [sources[target], sources[index]];
    setDraft({ ...draft, sources: sources.map((source, order) => ({ ...source, order })) });
  };

  const remove = (index: number) => {
    setDraft({
      ...draft,
      sources: draft.sources.filter((_, sourceIndex) => sourceIndex !== index)
        .map((source, order) => ({ ...source, order })),
    });
  };

  const addSource = (connectionId: string, label: string, kind: "connection" | "extraetf" = "connection") => {
    setDraft((current) => {
      if (!current || current.sources.some((source) => source.connection_id === connectionId)) return current;
      return {
        ...current,
        sources: [...current.sources, {
          connection_id: connectionId,
          source_kind: kind,
          label,
          enabled: true,
          order: current.sources.length,
          include_cash: kind !== "extraetf",
        }],
      };
    });
  };

  async function handleConnected(connection: LocalConnection, label: string) {
    addSource(connection.id, label);
    await onConnectionsChanged();
    await loadConnections();
  }

  return <div className="fixed inset-0 z-50 flex justify-end bg-black/35" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="flex h-full w-full max-w-xl flex-col border-l bg-background shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="portfolio-source-editor-title">
      <header className="flex items-start justify-between border-b p-5">
        <div><h2 id="portfolio-source-editor-title" className="text-lg font-semibold">{t("portfolio.editor.title")}</h2><p className="mt-1 text-xs text-muted-foreground">{t("portfolio.editor.subtitle")}</p></div>
        <button type="button" onClick={onClose} className="rounded-md p-2 hover:bg-muted" aria-label={t("portfolio.editor.close")}><X className="h-4 w-4" /></button>
      </header>

      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        <fieldset><legend className="text-sm font-medium">{t("portfolio.editor.currency")}</legend><div className="mt-2 grid grid-cols-4 gap-2">{(["USD", "CNY", "HKD", "EUR"] as const).map((currency) => <button key={currency} type="button" onClick={() => setDraft({ ...draft, display_currency: currency })} className={`rounded-md border px-3 py-2 text-sm ${draft.display_currency === currency ? "border-primary bg-primary/5 text-primary" : "bg-card"}`}>{currency}</button>)}</div></fieldset>

        <section>
          <div className="flex items-end justify-between gap-3"><div><h3 className="text-sm font-medium">{t("portfolio.editor.selected")}</h3><p className="mt-1 text-xs text-muted-foreground">{t("portfolio.editor.selectedHint")}</p></div><span className="text-xs text-muted-foreground">{draft.sources.length}</span></div>
          <div className="mt-3 space-y-3">
            {draft.sources.map((source, index) => {
              const connection = catalog.find((item) => item.connection_id === source.connection_id);
              return <article key={source.connection_id} className="rounded-lg border bg-card p-4">
                <div className="flex items-start gap-3">
                  <input type="checkbox" checked={source.enabled} onChange={(event) => updateSource(index, { enabled: event.target.checked })} className="mt-2 h-4 w-4 accent-primary" aria-label={t("portfolio.editor.enableAccount")} />
                  <div className="min-w-0 flex-1"><input value={source.label} onChange={(event) => updateSource(index, { label: event.target.value })} className={fieldClass} aria-label={t("portfolio.editor.accountLabel")} /><div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground"><span>{connection?.connector.toUpperCase()}</span><span>·</span><span>{source.source_kind === "extraetf" ? t("portfolio.imports.source") : connection?.environment === "live" ? t("portfolio.env.live") : t("portfolio.env.paper")}</span><span>·</span><span>{connection?.transport}</span></div></div>
                  <div className="flex gap-1"><button type="button" onClick={() => move(index, -1)} disabled={index === 0} className="rounded p-1.5 hover:bg-muted disabled:opacity-30" aria-label={t("portfolio.editor.moveUp")}><ArrowUp className="h-4 w-4" /></button><button type="button" onClick={() => move(index, 1)} disabled={index === draft.sources.length - 1} className="rounded p-1.5 hover:bg-muted disabled:opacity-30" aria-label={t("portfolio.editor.moveDown")}><ArrowDown className="h-4 w-4" /></button><button type="button" onClick={() => remove(index)} className="rounded p-1.5 text-danger hover:bg-danger/10" aria-label={t("portfolio.editor.removeAccount")}><Trash2 className="h-4 w-4" /></button></div>
                </div>
                {source.source_kind !== "extraetf" && <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={source.include_cash} onChange={(event) => updateSource(index, { include_cash: event.target.checked })} className="h-4 w-4 accent-primary" />{t("portfolio.editor.includeCash")}</label>}
              </article>;
            })}
            {!draft.sources.length ? <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t("portfolio.editor.noAccounts")}</div> : null}
          </div>
        </section>

        <section className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2"><Plus className="h-4 w-4 text-primary" /><h3 className="text-sm font-medium">{t("portfolio.editor.addTitle")}</h3></div>
          <p className="mt-1 text-xs text-muted-foreground">{t("portfolio.editor.addHint")}</p>
          <BrokerConnectForm data={connections} onConnected={handleConnected} />
          {connectionsError ? <p role="alert" className="mt-2 text-xs break-words text-danger">{connectionsError}</p> : null}
          {unused.length ? <div className="mt-5 border-t pt-4">
            <h4 className="text-xs font-medium text-muted-foreground">{t("portfolio.connections.listTitle")}</h4>
            <ul className="mt-2 divide-y">
              {unused.map((connection) => <li key={connection.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0"><div className="text-sm">{connection.label}</div><div className="mt-0.5 flex flex-wrap gap-1.5 text-xs text-muted-foreground">{connection.kind === "extraetf" ? <span>{t("portfolio.imports.source")}</span> : <><span>{connection.connector.toUpperCase()}</span><span>·</span><span>{connection.environment === "live" ? t("portfolio.env.live") : t("portfolio.env.paper")}</span><span>·</span><span>{t("portfolio.connections.readOnly")}</span></>}</div></div>
                <button type="button" onClick={() => addSource(connection.id, connection.label, connection.kind)} className="inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs"><Plus className="h-3.5 w-3.5" />{t("portfolio.editor.add")}</button>
              </li>)}
            </ul>
          </div> : null}
          <button type="button" onClick={() => setConnectionCenterOpen(true)} className="mt-4 inline-flex items-center gap-1.5 text-xs text-primary"><Settings2 className="h-3.5 w-3.5" />{t("portfolio.editor.openConnections")}</button>
        </section>

        <ExtraEtfImport onImported={onConnectionsChanged} />
      </div>

      <footer className="flex items-center justify-between gap-3 border-t p-5"><p className="text-xs text-muted-foreground">{t("portfolio.editor.footerHint")}</p><div className="flex gap-2"><button type="button" onClick={onClose} className="rounded-md border px-4 py-2 text-sm">{t("portfolio.editor.cancel")}</button><button type="button" disabled={saving} onClick={() => void onSave({ ...draft, sources: draft.sources.map((source, order) => ({ ...source, order })) })} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"><Save className="h-4 w-4" />{saving ? t("portfolio.editor.saving") : t("portfolio.editor.save")}</button></div></footer>
    </section>
    <ConnectionCenter open={connectionCenterOpen} onClose={() => setConnectionCenterOpen(false)} onChanged={onConnectionsChanged} />
  </div>;
}

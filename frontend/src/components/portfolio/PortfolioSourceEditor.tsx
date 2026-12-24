import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowDown, ArrowUp, Loader2, Plus, RefreshCw, Save, Settings2, Trash2, X } from "lucide-react";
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
  loading?: boolean;
  loadError?: string | null;
  onClose: () => void;
  onReload: () => Promise<void>;
  onSave: (settings: PortfolioSettings) => Promise<void>;
  onConnectionsChanged: () => Promise<void>;
}

const fieldClass = "w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-primary";
const EMPTY_SETTINGS: PortfolioSettings = { display_currency: "USD", sources: [] };

function cloneSettings(settings: PortfolioSettings): PortfolioSettings {
  return { ...settings, sources: settings.sources.map((source) => ({ ...source })) };
}

/**
 * Drawer that edits which local read-only connections feed the portfolio and
 * how they are displayed. A broker can be connected right here, in this one
 * drawer; the connection center stays available for testing and advanced
 * settings. It never collects or stores credentials itself.
 */
export function PortfolioSourceEditor({ open, settings, catalog, saving, loading = false, loadError = null, onClose, onReload, onSave, onConnectionsChanged }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<PortfolioSettings | null>(null);
  const [connectionCenterOpen, setConnectionCenterOpen] = useState(false);
  const [connections, setConnections] = useState<ConnectionsResponse | null>(null);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const dirty = useRef(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpen.current = false;
      setDraft(null);
      return;
    }
    if (!wasOpen.current) {
      wasOpen.current = true;
      dirty.current = false;
      setDraft(settings ? cloneSettings(settings) : null);
    } else if (settings && !dirty.current) {
      setDraft(cloneSettings(settings));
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

  const activeDraft = useMemo(
    () => draft ?? (settings ? cloneSettings(settings) : EMPTY_SETTINGS),
    [draft, settings],
  );

  const unused = useMemo(() => {
    const selected = new Set(activeDraft.sources.map((source) => source.connection_id));
    const rows: Array<{ id: string; label: string; connector: string; environment: string; kind: "connection" | "extraetf" }> = catalog
      .filter((item) => !selected.has(item.connection_id))
      .map((item) => ({ id: item.connection_id, label: item.label, connector: item.connector, environment: item.environment, kind: item.source_kind === "extraetf" ? "extraetf" : "connection" }));
    for (const connection of connections?.connections ?? []) {
      if (selected.has(connection.id) || rows.some((row) => row.id === connection.id)) continue;
      if (connection.portfolio_eligible === false) continue;
      rows.push({ id: connection.id, label: connection.label, connector: connection.connector, environment: connection.environment, kind: "connection" });
    }
    return rows;
  }, [catalog, connections, activeDraft]);

  if (!open) return null;

  const editDraft = (update: (current: PortfolioSettings) => PortfolioSettings) => {
    dirty.current = true;
    setDraft((current) => update(current ?? cloneSettings(settings ?? EMPTY_SETTINGS)));
  };

  const updateSource = (index: number, update: Partial<PortfolioSourceSettings>) => {
    editDraft((current) => ({
      ...current,
      sources: current.sources.map((source, sourceIndex) => sourceIndex === index ? { ...source, ...update } : source),
    }));
  };

  const move = (index: number, direction: -1 | 1) => {
    editDraft((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.sources.length) return current;
      const sources = [...current.sources];
      [sources[index], sources[target]] = [sources[target], sources[index]];
      return { ...current, sources: sources.map((source, order) => ({ ...source, order })) };
    });
  };

  const remove = (index: number) => {
    editDraft((current) => ({
      ...current,
      sources: current.sources.filter((_, sourceIndex) => sourceIndex !== index)
        .map((source, order) => ({ ...source, order })),
    }));
  };

  const addSource = (connectionId: string, label: string, kind: "connection" | "extraetf" = "connection") => {
    editDraft((current) => {
      if (current.sources.some((source) => source.connection_id === connectionId)) return current;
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

      {settings === null ? (
        <div className="flex flex-1 items-center justify-center p-5">
          {loading ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("portfolio.editor.loading")}
            </div>
          ) : (
            <div role="alert" className="w-full max-w-md rounded-lg border border-danger/30 bg-danger/5 p-6 text-center">
              <AlertTriangle className="mx-auto h-6 w-6 text-danger" />
              <p className="mt-3 text-sm font-medium text-danger">{t("portfolio.editor.loadError")}</p>
              {loadError ? <p className="mt-1 text-xs text-muted-foreground">{loadError}</p> : null}
              <button type="button" onClick={() => void onReload()} className="mt-4 inline-flex items-center gap-2 rounded-md border bg-card px-4 py-2 text-sm">
                <RefreshCw className="h-4 w-4" />
                {t("portfolio.editor.retry")}
              </button>
            </div>
          )}
        </div>
      ) : (
      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        <fieldset><legend className="text-sm font-medium">{t("portfolio.editor.currency")}</legend><div className="mt-2 grid grid-cols-4 gap-2">{(["USD", "CNY", "HKD", "EUR"] as const).map((currency) => <button key={currency} type="button" onClick={() => editDraft((current) => ({ ...current, display_currency: currency }))} className={`rounded-md border px-3 py-2 text-sm ${activeDraft.display_currency === currency ? "border-primary bg-primary/5 text-primary" : "bg-card"}`}>{currency}</button>)}</div></fieldset>

        <section>
          <div className="flex items-end justify-between gap-3"><div><h3 className="text-sm font-medium">{t("portfolio.editor.selected")}</h3><p className="mt-1 text-xs text-muted-foreground">{t("portfolio.editor.selectedHint")}</p></div><span className="text-xs text-muted-foreground">{activeDraft.sources.length}</span></div>
          <div className="mt-3 space-y-3">
            {activeDraft.sources.map((source, index) => {
              const connection = catalog.find((item) => item.connection_id === source.connection_id);
              return <article key={source.connection_id} className="rounded-lg border bg-card p-4">
                <div className="flex items-start gap-3">
                  <input type="checkbox" checked={source.enabled} onChange={(event) => updateSource(index, { enabled: event.target.checked })} className="mt-2 h-4 w-4 accent-primary" aria-label={t("portfolio.editor.enableAccount")} />
                  <div className="min-w-0 flex-1"><input value={source.label} onChange={(event) => updateSource(index, { label: event.target.value })} className={fieldClass} aria-label={t("portfolio.editor.accountLabel")} /><div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground"><span>{connection?.connector.toUpperCase()}</span><span>·</span><span>{source.source_kind === "extraetf" ? t("portfolio.imports.source") : connection?.environment === "live" ? t("portfolio.env.live") : t("portfolio.env.paper")}</span><span>·</span><span>{connection?.transport}</span></div></div>
                  <div className="flex gap-1"><button type="button" onClick={() => move(index, -1)} disabled={index === 0} className="rounded p-1.5 hover:bg-muted disabled:opacity-30" aria-label={t("portfolio.editor.moveUp")}><ArrowUp className="h-4 w-4" /></button><button type="button" onClick={() => move(index, 1)} disabled={index === activeDraft.sources.length - 1} className="rounded p-1.5 hover:bg-muted disabled:opacity-30" aria-label={t("portfolio.editor.moveDown")}><ArrowDown className="h-4 w-4" /></button><button type="button" onClick={() => remove(index)} className="rounded p-1.5 text-danger hover:bg-danger/10" aria-label={t("portfolio.editor.removeAccount")}><Trash2 className="h-4 w-4" /></button></div>
                </div>
                {source.source_kind !== "extraetf" && <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={source.include_cash} onChange={(event) => updateSource(index, { include_cash: event.target.checked })} className="h-4 w-4 accent-primary" />{t("portfolio.editor.includeCash")}</label>}
              </article>;
            })}
            {!activeDraft.sources.length ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t("portfolio.editor.noAccounts")}</div> : null}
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
      )}

      <footer className="flex items-center justify-between gap-3 border-t p-5"><p className="text-xs text-muted-foreground">{t("portfolio.editor.footerHint")}</p><div className="flex gap-2"><button type="button" onClick={onClose} className="rounded-md border px-4 py-2 text-sm">{t("portfolio.editor.cancel")}</button><button type="button" disabled={saving || loading || !settings} onClick={() => void onSave({ ...activeDraft, sources: activeDraft.sources.map((source, order) => ({ ...source, order })) })} className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"><Save className="h-4 w-4" />{saving ? t("portfolio.editor.saving") : t("portfolio.editor.save")}</button></div></footer>
    </section>
    <ConnectionCenter open={connectionCenterOpen} onClose={() => setConnectionCenterOpen(false)} onChanged={onConnectionsChanged} />
  </div>;
}

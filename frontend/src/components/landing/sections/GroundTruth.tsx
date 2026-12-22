import type { LiveResource } from "@/hooks/useLiveResource";
import type {
  AlphaReadiness,
  DataCapabilities,
  DataSourceSettings,
} from "@/lib/landingApi";
import { DataState } from "../primitives/DataState";
import { ScrollReveal } from "../primitives/ScrollReveal";
import { TiltPanel } from "../primitives/TiltPanel";

type GroundTruthProps = {
  capabilities: LiveResource<DataCapabilities>;
  dataSources: LiveResource<DataSourceSettings>;
  readiness: LiveResource<AlphaReadiness>;
};

const MARKET_LABELS: Record<string, string> = {
  a_share: "A-shares",
  us_equity: "US equities",
  hk_equity: "HK equities",
  india_equity: "India equities",
  jp_equity: "Japan equities",
  kr_equity: "Korea equities",
  ca_equity: "Canada equities",
  ar_equity: "Argentina equities",
  br_equity: "Brazil equities",
  uk_equity: "UK equities",
  vietnam_equity: "Vietnam equities",
  taiwan_equity: "Taiwan equities",
  europe_equity: "Europe equities",
  futures: "Futures",
  forex: "Forex",
  crypto: "Crypto",
  fund: "Funds",
  macro: "Macro",
  options: "Options",
};

const UNIVERSE_LABELS: Record<string, string> = {
  sp500: "S&P 500",
  nifty100: "NIFTY 100",
  csi300: "CSI 300",
  "btc-usdt": "BTC-USDT",
};

function marketLabel(key: string): string {
  return MARKET_LABELS[key] ?? key.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatReason(reason?: string): string {
  if (!reason) return "—";
  return reason.replace(/_/g, " ");
}

function isHiddenSource(source: string): boolean {
  return source.toLowerCase() === "lse";
}

export function GroundTruth({ capabilities, dataSources, readiness }: GroundTruthProps) {
  const rawMarketSources = capabilities.data?.historical_bars?.markets ?? {};
  const marketSources: Record<string, string[]> = {};
  for (const [market, sources] of Object.entries(rawMarketSources)) {
    const visible = sources.filter((source) => !isHiddenSource(source));
    if (visible.length > 0) marketSources[market] = visible;
  }
  const markets = Object.keys(marketSources);
  const sourceRows = (capabilities.data?.history_datasets?.sources ?? []).filter(
    (row) => !isHiddenSource(row.source),
  );
  const sourceNames = sourceRows.length > 0
    ? sourceRows.map((row) => row.source)
    : Array.from(new Set(Object.values(marketSources).flat()));
  const authBySource = new Map(sourceRows.map((row) => [row.source, Boolean(row.requires_auth)]));
  const readinessEntries = Object.entries(readiness.data?.universes ?? {});
  const settings = dataSources.data;
  const pairCount = Object.values(marketSources).reduce((total, list) => total + list.length, 0);

  return (
    <section className="landing-section" id="ground" aria-labelledby="ground-title">
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <span className="landing-kicker">Ground truth</span>
          <h2 id="ground-title" className="landing-h2">
            Coverage by market and source
          </h2>
          <p className="landing-lede">
            Data sources and configured coverage for each market. The matrix shows which sources
            cover each market. Readiness shows which universes can run now.
          </p>
        </ScrollReveal>

        <div className="gt-grid">
          <TiltPanel className="gt-panel" tilt={2.5}>
            <div className="gt-panel-head">
              <h3 className="gt-panel-title">Configured coverage</h3>
              <span className="gt-panel-note">Not live health</span>
            </div>
            <DataState
              status={capabilities.status}
              onRetry={capabilities.retry}
              loadingLabel="Loading coverage map…"
              unavailableLabel="Coverage map unavailable"
            >
              {markets.length > 0 && sourceNames.length > 0 ? (
                <>
                  <div className="gt-matrix-scroll" role="region" aria-label="Configured coverage matrix" tabIndex={0}>
                    <table className="gt-matrix">
                      <caption className="sr-only">
                        Configured market coverage by data source
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col" className="gt-corner">
                            Market
                          </th>
                          {sourceNames.map((source) => (
                            <th key={source} scope="col" className="gt-source">
                              <span>{source}</span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {markets.map((market) => (
                          <tr key={market}>
                            <th scope="row" className="gt-market">
                              {marketLabel(market)}
                            </th>
                            {sourceNames.map((source) => {
                              const active = marketSources[market]?.includes(source) ?? false;
                              const auth = authBySource.get(source);
                              const state = !active
                                ? "not configured"
                                : source === "local"
                                  ? "local"
                                  : auth
                                    ? "key required"
                                    : "free";
                              const className = !active
                                ? "is-off"
                                : source === "local"
                                  ? "is-local"
                                  : auth
                                    ? "is-auth"
                                    : "is-free";
                              return (
                                <td key={source}>
                                  <span
                                    className={`gt-cell ${className}`}
                                    role="img"
                                    aria-label={`${marketLabel(market)}, ${source}, ${state}`}
                                    title={`${marketLabel(market)} / ${source} / ${state}`}
                                  />
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="gt-legend" role="group" aria-label="Coverage legend">
                    <span><i className="gt-swatch is-free" aria-hidden="true" />Free</span>
                    <span><i className="gt-swatch is-auth" aria-hidden="true" />Key required</span>
                    <span><i className="gt-swatch is-local" aria-hidden="true" />Local</span>
                    <span><i className="gt-swatch is-off" aria-hidden="true" />Not configured</span>
                  </div>
                  <p className="gt-counts">
                    <span>{markets.length} {markets.length === 1 ? "market" : "markets"}</span>
                    <span>{sourceNames.length} {sourceNames.length === 1 ? "source" : "sources"}</span>
                    <span>{pairCount} market-source {pairCount === 1 ? "pair" : "pairs"}</span>
                  </p>
                </>
              ) : (
                <p className="gt-empty">No configured coverage returned.</p>
              )}
            </DataState>
          </TiltPanel>

          <div className="gt-side">
            <TiltPanel className="gt-panel" delay={0.08} tilt={3}>
              <div className="gt-panel-head">
                <h3 className="gt-panel-title">Universe readiness</h3>
                <span className="gt-panel-note">Live check</span>
              </div>
              <DataState
                status={readiness.status}
                onRetry={readiness.retry}
                loadingLabel="Loading readiness…"
                unavailableLabel="Readiness unavailable"
              >
                <ul className="gt-readiness">
                  {readinessEntries.map(([key, value]) => (
                    <li key={key}>
                      <span className={`ev-ready-dot ${value.ready ? "is-ready" : "is-blocked"}`} aria-hidden="true" />
                      <span className="gt-ready-name">{UNIVERSE_LABELS[key] ?? key}</span>
                      <span className={`gt-ready-state ${value.ready ? "is-ready" : "is-blocked"}`}>
                        {value.ready ? "Ready" : "Blocked"}
                      </span>
                      <span className="gt-ready-reason">{formatReason(value.reason)}</span>
                    </li>
                  ))}
                </ul>
              </DataState>
            </TiltPanel>

            <TiltPanel className="gt-panel" delay={0.14} tilt={3}>
              <div className="gt-panel-head">
                <h3 className="gt-panel-title">Optional data keys</h3>
                <span className="gt-panel-note">Dashboard</span>
              </div>
              <DataState
                status={dataSources.status}
                onRetry={dataSources.retry}
                loadingLabel="Loading source settings…"
                unavailableLabel="Source settings unavailable"
              >
                <ul className="gt-flags">
                  <li>
                    <span className={`gt-flag-dot ${settings?.tushare_token_configured ? "is-on" : "is-off"}`} aria-hidden="true" />
                    <span>Tushare token</span>
                    <b>{settings?.tushare_token_configured ? "Configured" : "Not configured"}</b>
                  </li>
                  <li>
                    <span className={`gt-flag-dot ${settings?.baostock_installed ? "is-on" : "is-off"}`} aria-hidden="true" />
                    <span>BaoStock</span>
                    <b>{settings?.baostock_installed ? "Installed" : "Not installed"}</b>
                  </li>
                </ul>
                <p className="gt-settings-note">
                  Provider keys are optional and managed in the main dashboard.
                </p>
              </DataState>
            </TiltPanel>
          </div>
        </div>
      </div>
    </section>
  );
}

import type { LiveResource } from "@/hooks/useLiveResource";
import type { CleanInstallState } from "@/lib/landingApi";
import { ScrollReveal } from "../primitives/ScrollReveal";
import { TiltPanel } from "../primitives/TiltPanel";

type Tile = {
  label: string;
  value: string;
  state: "empty" | "offline" | "unknown" | "ready";
};

export function CleanInstall({ state }: { state: LiveResource<CleanInstallState> }) {
  const data = state.data;
  const anyKnown = Boolean(
    data &&
      (data.portfolio !== null ||
        data.paperAccounts !== null ||
        data.projects !== null ||
        data.automations !== null ||
        data.brokerBridge !== null ||
        data.shannon !== null),
  );

  const tiles: Tile[] = data
    ? [
        {
          label: "Portfolio",
          value: data.portfolio ? (data.portfolio.status === "empty" ? "Empty" : "Populated") : "Unknown",
          state: data.portfolio ? "empty" : "unknown",
        },
        {
          label: "Paper accounts",
          value: data.paperAccounts === null ? "Unknown" : data.paperAccounts === 0 ? "None" : String(data.paperAccounts),
          state: data.paperAccounts === null ? "unknown" : "empty",
        },
        {
          label: "Projects",
          value: data.projects === null ? "Unknown" : data.projects === 0 ? "None" : String(data.projects),
          state: data.projects === null ? "unknown" : "empty",
        },
        {
          label: "Automations",
          value: data.automations === null ? "Unknown" : data.automations === 0 ? "None" : String(data.automations),
          state: data.automations === null ? "unknown" : "empty",
        },
        {
          label: "Broker bridge",
          value: data.brokerBridge ? (data.brokerBridge.connected ? "Connected" : "Offline") : "Unknown",
          state: data.brokerBridge ? (data.brokerBridge.connected ? "ready" : "offline") : "unknown",
        },
        {
          label: "Shannon",
          value: data.shannon ? (data.shannon.configured ? "Configured" : "Not configured") : "Unknown",
          state: data.shannon ? (data.shannon.configured ? "ready" : "offline") : "unknown",
        },
      ]
    : [];

  return (
    <section className="landing-section" id="clean" aria-labelledby="clean-title">
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <span className="landing-kicker">Local state</span>
          <h2 id="clean-title" className="landing-h2">
            Portfolio, accounts and connections
          </h2>
          <p className="landing-lede">
            Read from the local endpoints on this machine. Connect a broker or import a CSV in the
            app to populate them.
          </p>
        </ScrollReveal>

        {state.status === "loading" ? (
          <div className="clean-state" role="status" aria-busy="true">
            Reading local state…
          </div>
        ) : !anyKnown ? (
          <div className="clean-state" role="status">
            <span>Local state unavailable.</span>
            <button type="button" className="landing-link-btn" onClick={state.retry}>
              Retry
            </button>
          </div>
        ) : (
          <TiltPanel className="clean-grid" tilt={2}>
            {tiles.map((tile) => (
              <div key={tile.label} className="clean-row" data-state={tile.state}>
                <span className="clean-dot" aria-hidden="true" />
                <span className="clean-label">{tile.label}</span>
                <strong className="clean-value">{tile.value}</strong>
              </div>
            ))}
          </TiltPanel>
        )}
      </div>
    </section>
  );
}

import { useState } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import type { LiveResource } from "@/hooks/useLiveResource";
import type { LandingSummary } from "@/lib/landingApi";
import { Tabs } from "../primitives/Tabs";
import { ScrollReveal } from "../primitives/ScrollReveal";
import { TiltPanel } from "../primitives/TiltPanel";

const GITHUB_URL = "https://github.com/Omegaiconz13/kova-ai";

const INSTALL_TABS = [
  {
    id: "local",
    label: "Local",
    lines: [
      "git clone https://github.com/Omegaiconz13/kova-ai.git",
      "cd kova-ai",
      "./scripts/dev up",
    ],
    copy: "git clone https://github.com/Omegaiconz13/kova-ai.git && cd kova-ai && ./scripts/dev up",
    note: "Starts the API on :8899 and the web UI on :5899. Add a model provider key in agent/.env first.",
  },
  {
    id: "docker",
    label: "Docker",
    lines: ["cp agent/.env.example agent/.env", "docker compose up --build"],
    copy: "cp agent/.env.example agent/.env && docker compose up --build",
    note: "Serves the built frontend and API together on :8899.",
  },
  {
    id: "mcp",
    label: "MCP",
    lines: ["vibe-trading-mcp", "# or: vibe-trading-mcp --transport http"],
    copy: "vibe-trading-mcp",
    note: "84 MCP tools over stdio by default. HTTP transport listens on 127.0.0.1:9200/mcp.",
  },
];

function CodeBlock({ lines, copy, note }: { lines: string[]; copy: string; note: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard?.writeText(copy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="open-code">
      <div className="open-code-top">
        <span className="open-code-label">Terminal</span>
        <button type="button" className="open-copy" onClick={onCopy} aria-label="Copy install commands">
          {copied ? <Check size={16} weight="regular" aria-hidden="true" /> : <Copy size={16} weight="regular" aria-hidden="true" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre>
        <code>
          {lines.map((line) => (
            <span key={line} className="open-code-line">
              <span className="open-code-prompt" aria-hidden="true">{line.startsWith("#") ? "" : "$"}</span>
              {line}
            </span>
          ))}
        </code>
      </pre>
      <p className="open-code-note">{note}</p>
    </div>
  );
}

export function OpenSource({ summary }: { summary: LiveResource<LandingSummary> }) {
  const counts = summary.data?.counts;
  const version = summary.data?.service.version;
  const facts = [
    { value: "MIT", label: "Open-source licence" },
    { value: "Self-hosted", label: "Runs on your machine" },
    { value: "Paper first", label: "Shadow and paper accounts" },
    { value: counts?.ui_languages ?? "—", label: "UI languages" },
    { value: counts?.mcp_tools ?? "—", label: "MCP tools" },
    { value: counts?.alphas ?? "—", label: "Alphas in the library" },
  ];

  return (
    <section className="landing-section" id="open" aria-labelledby="open-title">
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <h2 id="open-title" className="landing-h2">
            Run Kova on your machine
          </h2>
          <p className="landing-lede">
            Kova is open source under MIT; clone it, add a model provider key and keep your data.
          </p>
        </ScrollReveal>

        <div className="open-grid">
          <TiltPanel className="open-side" tilt={2.5}>
            <div className="open-facts">
              {facts.map((fact) => (
                <div key={fact.label}>
                  <b>{fact.value}</b>
                  <span>{fact.label}</span>
                </div>
              ))}
            </div>
            <p className="open-copy-text">
              Kova is a fork of Vibe-Trading by HKUDS. It keeps the upstream research engine,
              backtests, CLI, API and MCP server, and adds the web terminal, charts, journal, edge
              lab and broker bridge.
            </p>
            <div className="open-links">
              <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
                Browse the repo
              </a>
              <a href={`${GITHUB_URL}#-quick-start`} target="_blank" rel="noopener noreferrer">
                Setup guide
              </a>
              <a href="https://github.com/Omegaiconz13/kova-ai/blob/main/guides/mcp.md" target="_blank" rel="noopener noreferrer">
                MCP guide
              </a>
              <a href="https://github.com/Omegaiconz13/kova-ai/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">
                MIT licence
              </a>
            </div>
            {version && (
              <p className="open-version">
                API v{version}
                {summary.data?.service.update_available ? " · update available" : ""}
              </p>
            )}
          </TiltPanel>

          <ScrollReveal className="open-tabs-wrap" delay={0.08}>
            <Tabs
              label="Install method"
              tabs={INSTALL_TABS.map((tab) => ({
                id: tab.id,
                label: tab.label,
                content: <CodeBlock lines={tab.lines} copy={tab.copy} note={tab.note} />,
              }))}
            />
          </ScrollReveal>
        </div>
      </div>
    </section>
  );
}

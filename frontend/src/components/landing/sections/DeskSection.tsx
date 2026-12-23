import { useEffect, useMemo, useRef, useState } from "react";
import type { LiveResource } from "@/hooks/useLiveResource";
import {
  fetchDeskDefinition,
  fetchDeskPresets,
  fetchDeskRoles,
  type DeskCatalog,
  type DeskDefinition,
  type DeskPreset,
  type DeskRole,
  type DeskTemplate,
} from "@/lib/landingApi";
import { DataState } from "../primitives/DataState";
import { ScrollReveal } from "../primitives/ScrollReveal";
import { TiltPanel } from "../primitives/TiltPanel";

type DeskSectionProps = {
  catalog: LiveResource<DeskCatalog>;
};

function formatTitle(id: string): string {
  return (id.split("/").pop() ?? id)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function nodeLabel(node: DeskDefinition["nodes"][number]): string {
  const raw = (node.mode ?? node.node_id).replace(/_/g, " ");
  return raw.length > 16 ? `${raw.slice(0, 15)}…` : raw;
}

function nodeColor(kind: string): string {
  if (kind === "chair") return "#38BDF8";
  if (kind === "report") return "#F5F5F7";
  return "#8E8E95";
}

function formatKind(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

export function DeskSection({ catalog }: DeskSectionProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  const [lazyNonce, setLazyNonce] = useState(0);
  const [presets, setPresets] = useState<DeskPreset[] | null>(null);
  const [roles, setRoles] = useState<DeskRole[] | null>(null);
  const [definition, setDefinition] = useState<DeskDefinition | null>(null);
  const [lazyStatus, setLazyStatus] = useState<"idle" | "loading" | "loaded" | "partial" | "unavailable">("idle");

  useEffect(() => {
    const element = sectionRef.current;
    if (!element || inView) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView) return;
    const controller = new AbortController();
    setLazyStatus("loading");
    let okCount = 0;
    let settledCount = 0;
    const settle = (success: boolean) => {
      if (controller.signal.aborted) return;
      if (success) okCount += 1;
      settledCount += 1;
      if (settledCount === 3) {
        setLazyStatus(okCount === 3 ? "loaded" : okCount > 0 ? "partial" : "unavailable");
      }
    };
    void fetchDeskDefinition(undefined, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setDefinition(value);
        settle(true);
      })
      .catch(() => settle(false))
      .finally(() => {
        if (controller.signal.aborted) return;
        void fetchDeskRoles(controller.signal)
          .then((value) => {
            if (controller.signal.aborted) return;
            setRoles(value.cards);
            settle(true);
          })
          .catch(() => settle(false))
          .finally(() => {
            if (controller.signal.aborted) return;
            void fetchDeskPresets(controller.signal)
              .then((value) => {
                if (controller.signal.aborted) return;
                setPresets(value);
                settle(true);
              })
              .catch(() => settle(false));
          });
      });
    return () => controller.abort();
  }, [inView, lazyNonce]);

  const catalogTemplates = catalog.data?.templates ?? [];
  const templateItems: DeskTemplate[] = useMemo(() => {
    if (presets) {
      return presets.map((preset) => ({
        id: `builtin/${preset.name}`,
        title: preset.title,
        description: preset.description,
        agent_count: preset.agent_count,
      }));
    }
    return catalogTemplates.map((id) => ({
      id,
      title: formatTitle(id),
      description: "",
      agent_count: null,
    }));
  }, [catalogTemplates, presets]);

  const nodes = definition?.nodes ?? [];
  const edges = definition?.edges ?? [];
  const topologyNote = definition
    ? `${nodes.length} ${nodes.length === 1 ? "node" : "nodes"} / ${edges.length} ${edges.length === 1 ? "edge" : "edges"}`
    : lazyStatus === "loading"
      ? "Loading…"
      : lazyStatus === "unavailable" || lazyStatus === "partial"
        ? "Unavailable"
        : "—";
  const rolesNote = roles
    ? `${roles.length} ${roles.length === 1 ? "role" : "roles"}`
    : lazyStatus === "loading"
      ? "Loading…"
      : lazyStatus === "unavailable" || lazyStatus === "partial"
        ? "Unavailable"
        : "—";
  const topology = useMemo(() => {
    if (nodes.length === 0) return null;
    const xs = nodes.map((node) => node.position?.x ?? 0);
    const ys = nodes.map((node) => node.position?.y ?? 0);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const width = 640;
    const height = 360;
    const padding = 48;
    const scale = Math.min(
      (width - padding * 2) / Math.max(1, maxX - minX),
      (height - padding * 2) / Math.max(1, maxY - minY),
    );
    const offsetX = (width - (maxX - minX) * scale) / 2;
    const offsetY = (height - (maxY - minY) * scale) / 2;
    const positions = new Map(
      nodes.map((node) => [
        node.node_id,
        {
          x: offsetX + ((node.position?.x ?? 0) - minX) * scale,
          y: offsetY + ((node.position?.y ?? 0) - minY) * scale,
        },
      ]),
    );
    return { width, height, positions };
  }, [nodes]);

  return (
    <section className="landing-section" id="desk" aria-labelledby="desk-title" ref={sectionRef}>
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <h2 id="desk-title" className="landing-h2">
            {templateItems.length > 0
              ? templateItems.length +
                (templateItems.length === 1 ? " workflow" : " workflows") +
                ", each with its own specialists"
              : "Workflows, each with its own specialists"}
          </h2>
          <p className="landing-lede">
            Pick a workflow, inspect its topology, and see the specialist roles it can call.
          </p>
        </ScrollReveal>

        <div className="desk-grid">
          <TiltPanel className="desk-panel desk-templates" tilt={2.5}>
            <div className="desk-panel-head">
              <h3 className="desk-panel-title">Bundled workflows</h3>
              <span className="desk-panel-note">
                {templateItems.length > 0
                  ? `${templateItems.length} ${templateItems.length === 1 ? "template" : "templates"}`
                  : "—"}
              </span>
            </div>
            <DataState
              status={catalog.status}
              onRetry={catalog.retry}
              loadingLabel="Loading workflows…"
              unavailableLabel="Desk catalog unavailable"
            >
              <ul className="desk-template-list" tabIndex={0} aria-label="Bundled workflows">
                {templateItems.map((template) => (
                  <li key={template.id}>
                    <div className="desk-template-top">
                      <span className="desk-template-name">{template.title}</span>
                      {template.agent_count !== null && (
                        <span className="desk-template-count">
                          {`${template.agent_count} ${template.agent_count === 1 ? "agent" : "agents"}`}
                        </span>
                      )}
                    </div>
                    {template.description && (
                      <p className="desk-template-desc">{template.description}</p>
                    )}
                  </li>
                ))}
              </ul>
            </DataState>
          </TiltPanel>

          <div className="desk-side">
            <TiltPanel className="desk-panel" delay={0.06} tilt={3}>
              <div className="desk-panel-head">
                <h3 className="desk-panel-title">Workflow topology</h3>
                <span className="desk-panel-note">{topologyNote}</span>
              </div>
              {!definition && (lazyStatus === "idle" || lazyStatus === "loading") ? (
                <p className="desk-state">Loading topology…</p>
              ) : definition && topology ? (
                <>
                  <svg
                    className="desk-topology"
                    viewBox={`0 0 ${topology.width} ${topology.height}`}
                    role="img"
                    aria-labelledby="desk-topology-title"
                  >
                    <title id="desk-topology-title">
                      Desk topology for {definition.definition_id}
                    </title>
                    {edges.map((edge, index) => {
                      const source = topology.positions.get(edge.source);
                      const target = topology.positions.get(edge.target);
                      if (!source || !target) return null;
                      return (
                        <line
                          key={`${edge.source}-${edge.target}-${index}`}
                          x1={source.x}
                          y1={source.y}
                          x2={target.x}
                          y2={target.y}
                          stroke="#2E2E36"
                          strokeWidth="1"
                        />
                      );
                    })}
                    {nodes.map((node) => {
                      const position = topology.positions.get(node.node_id);
                      if (!position) return null;
                      return (
                        <g key={node.node_id}>
                          <rect
                            x={position.x - 6}
                            y={position.y - 6}
                            width="12"
                            height="12"
                            rx="2"
                            fill={nodeColor(node.kind)}
                          />
                          <text
                            x={position.x}
                            y={position.y + 22}
                            textAnchor="middle"
                            fontSize="11"
                            fill="#8E8E95"
                          >
                            {nodeLabel(node)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                  <ul className="desk-node-list" aria-label="Workflow nodes">
                    {nodes.map((node) => (
                      <li key={node.node_id}>
                        <span className="desk-node-kind">{formatKind(node.kind)}</span>
                        <span className="desk-node-id">{node.node_id}</span>
                        <span className="desk-node-mode">{node.mode ?? node.role_ref?.role_id ?? "—"}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <div className="desk-state">
                  <span>Topology unavailable.</span>
                  <button
                    type="button"
                    className="landing-link-btn"
                    onClick={() => setLazyNonce((value) => value + 1)}
                  >
                    Retry
                  </button>
                </div>
              )}
            </TiltPanel>

            <TiltPanel className="desk-panel" delay={0.12} tilt={3}>
              <div className="desk-panel-head">
                <h3 className="desk-panel-title">Specialist roles</h3>
                <span className="desk-panel-note">{rolesNote}</span>
              </div>
              {roles ? (
                <ul className="desk-role-list" tabIndex={0} aria-label="Specialist roles">
                  {roles.map((role) => (
                    <li key={role.role_id}>
                      <span>{role.name_en}</span>
                      <span className="desk-role-group">{role.group}</span>
                    </li>
                  ))}
                </ul>
              ) : lazyStatus === "idle" || lazyStatus === "loading" ? (
                <p className="desk-state">Loading roles…</p>
              ) : (
                <div className="desk-state">
                  <span>Roles unavailable.</span>
                  <button
                    type="button"
                    className="landing-link-btn"
                    onClick={() => setLazyNonce((value) => value + 1)}
                  >
                    Retry
                  </button>
                </div>
              )}
            </TiltPanel>
          </div>
        </div>
      </div>
    </section>
  );
}

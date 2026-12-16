import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { WorkspaceShell, type WorkspaceTab } from "@/components/layout/WorkspaceShell";
import { EdgeStatsTab, PropFirmTab } from "./EdgeLabPage";
import { ResearchLab } from "./ResearchLab";
import { AlphaZoo } from "./AlphaZoo";
import { Correlation } from "./Correlation";

type QuantTab = "edge-stats" | "prop-sim" | "robustness" | "factors" | "correlations";

const TAB_IDS: readonly QuantTab[] = [
  "edge-stats",
  "prop-sim",
  "robustness",
  "factors",
  "correlations",
];

function parseTab(value: string | null): QuantTab {
  return TAB_IDS.includes(value as QuantTab) ? (value as QuantTab) : "edge-stats";
}

export function QuantLabPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const active = parseTab(searchParams.get("tab"));

  const tabs: readonly WorkspaceTab<QuantTab>[] = [
    { id: "edge-stats", label: t("workspaces.edgeStats") },
    { id: "prop-sim", label: t("workspaces.propSim") },
    { id: "robustness", label: t("workspaces.robustness") },
    { id: "factors", label: t("layout.alphaZoo") },
    { id: "correlations", label: t("layout.correlation") },
  ];

  function changeTab(tab: QuantTab) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    if (tab !== "robustness") next.delete("job");
    setSearchParams(next, { replace: true });
  }

  return (
    <WorkspaceShell
      title={t("layout.quantLab")}
      subtitle={t("workspaces.quantLabSubtitle")}
      tabs={tabs}
      active={active}
      onChange={changeTab}
    >
      {active === "edge-stats" ? <EdgeStatsTab /> : null}
      {active === "prop-sim" ? <PropFirmTab /> : null}
      {active === "robustness" ? <ResearchLab /> : null}
      {active === "factors" ? <AlphaZoo /> : null}
      {active === "correlations" ? <Correlation /> : null}
    </WorkspaceShell>
  );
}

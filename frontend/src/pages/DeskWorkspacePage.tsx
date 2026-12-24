import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { WorkspaceShell, type WorkspaceTab } from "@/components/layout/WorkspaceShell";
import { Desk } from "./Desk";
import { Reports } from "./Reports";
import { Compare } from "./Compare";
import { Projects } from "./Projects";

type DeskTab = "playbooks" | "backtests" | "compare" | "projects";

const TAB_IDS: readonly DeskTab[] = ["playbooks", "backtests", "compare", "projects"];

function parseTab(value: string | null): DeskTab {
  return TAB_IDS.includes(value as DeskTab) ? (value as DeskTab) : "playbooks";
}

export function DeskWorkspacePage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const active = parseTab(searchParams.get("tab"));

  const tabs: readonly WorkspaceTab<DeskTab>[] = [
    { id: "playbooks", label: t("workspaces.playbooks") },
    { id: "backtests", label: t("layout.reports") },
    { id: "compare", label: t("workspaces.tabCompare") },
    { id: "projects", label: t("layout.projects") },
  ];

  function changeTab(tab: DeskTab) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    next.delete("definition");
    setSearchParams(next, { replace: true });
  }

  return (
    <WorkspaceShell
      title={t("layout.desk")}
      subtitle={t("workspaces.deskSubtitle")}
      tabs={tabs}
      active={active}
      onChange={changeTab}
    >
      {active === "playbooks" ? <Desk /> : null}
      {active === "backtests" ? <Reports /> : null}
      {active === "compare" ? <Compare /> : null}
      {active === "projects" ? <Projects /> : null}
    </WorkspaceShell>
  );
}

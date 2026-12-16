import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { WorkspaceShell, type WorkspaceTab } from "@/components/layout/WorkspaceShell";
import { Portfolio } from "./Portfolio";
import { PaperTrading } from "./PaperTrading";
import { Runtime } from "./Runtime";

type AccountsTab = "portfolio" | "paper" | "personal" | "status";

const TAB_IDS: readonly AccountsTab[] = ["portfolio", "paper", "personal", "status"];

function parseTab(value: string | null): AccountsTab {
  return TAB_IDS.includes(value as AccountsTab) ? (value as AccountsTab) : "portfolio";
}

export function AccountsPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const active = parseTab(searchParams.get("tab"));

  const tabs: readonly WorkspaceTab<AccountsTab>[] = [
    { id: "portfolio", label: t("workspaces.tabPortfolio") },
    { id: "paper", label: t("workspaces.tabPaper") },
    { id: "personal", label: t("workspaces.tabPersonal") },
    { id: "status", label: t("workspaces.tabStatus") },
  ];

  function changeTab(tab: AccountsTab) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    setSearchParams(next, { replace: true });
  }

  return (
    <WorkspaceShell
      title={t("layout.accounts")}
      subtitle={t("workspaces.accountsSubtitle")}
      tabs={tabs}
      active={active}
      onChange={changeTab}
    >
      {active === "portfolio" ? <Portfolio /> : null}
      {active === "paper" ? <PaperTrading embedded view="accounts" /> : null}
      {active === "personal" ? <PaperTrading embedded view="personal" /> : null}
      {active === "status" ? <Runtime /> : null}
    </WorkspaceShell>
  );
}

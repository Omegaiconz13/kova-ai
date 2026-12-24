import { Suspense, lazy, type ComponentType } from "react";
import { createBrowserRouter, Navigate, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { Layout } from "@/components/layout/Layout";
import { LandingMark } from "@/components/landing/LandingMark";

const LandingPage = lazy(() =>
  import("@/pages/LandingPage").then((m) => ({ default: m.LandingPage })),
);
const Home = lazy(() => import("@/pages/Home").then((m) => ({ default: m.Home })));
const Agent = lazy(() => import("@/pages/Agent").then((m) => ({ default: m.Agent })));
const DeskWorkspacePage = lazy(() =>
  import("@/pages/DeskWorkspacePage").then((m) => ({ default: m.DeskWorkspacePage })),
);
const DeskEdit = lazy(() => import("@/pages/DeskEdit").then((m) => ({ default: m.DeskEdit })));
const DeskRun = lazy(() => import("@/pages/DeskRun").then((m) => ({ default: m.DeskRun })));
const RunDetail = lazy(() =>
  import("@/pages/RunDetail").then((m) => ({ default: m.RunDetail })),
);
const Compare = lazy(() =>
  import("@/pages/Compare").then((m) => ({ default: m.Compare })),
);
const Settings = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.Settings })),
);
const Scheduled = lazy(() =>
  import("@/pages/Scheduled").then((m) => ({ default: m.Scheduled })),
);
const Projects = lazy(() =>
  import("@/pages/Projects").then((m) => ({ default: m.Projects })),
);
const AccountsPage = lazy(() =>
  import("@/pages/AccountsPage").then((m) => ({ default: m.AccountsPage })),
);
const StrategiesPage = lazy(() =>
  import("@/pages/StrategiesPage").then((m) => ({ default: m.StrategiesPage })),
);
const StrategyDetailPage = lazy(() =>
  import("@/pages/StrategyDetailPage").then((m) => ({ default: m.StrategyDetailPage })),
);
const QuantLabPage = lazy(() =>
  import("@/pages/QuantLabPage").then((m) => ({ default: m.QuantLabPage })),
);
const AlphaZoo = lazy(() =>
  import("@/pages/AlphaZoo").then((m) => ({ default: m.AlphaZoo })),
);
const OptionsLab = lazy(() =>
  import("@/pages/OptionsLab").then((m) => ({ default: m.OptionsLab })),
);
const MarketsPage = lazy(() =>
  import("@/pages/MarketsPage").then((m) => ({ default: m.MarketsPage })),
);
const JournalPage = lazy(() =>
  import("@/pages/JournalPage").then((m) => ({ default: m.JournalPage })),
);

function PageLoader() {
  const { t } = useTranslation();
  return (
    <div role="status" className="flex h-[60vh] items-center justify-center text-muted-foreground">
      {t("settings.loading")}
    </div>
  );
}

function LandingLoader() {
  return (
    <div aria-label="Loading Kova AI" className="landing-boot" role="status">
      <LandingMark className="landing-boot-mark" />
      <span className="landing-boot-bar" />
    </div>
  );
}

function wrap(Component: ComponentType) {
  return (
    <Suspense fallback={<PageLoader />}>
      <Component />
    </Suspense>
  );
}

/**
 * Sends old standalone links to their workspace tab while keeping every query
 * parameter, such as `?job=` or `?account=`. A `?personal` paper-trade link
 * opens the Personal Strategy tab instead of Paper Trade.
 */
function RedirectWithQuery({ to, tab }: { to: string; tab: string }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const nextTab = to === "/accounts" && tab === "paper" && params.has("personal")
    ? "personal"
    : tab;
  params.set("tab", nextTab);
  return <Navigate to={`${to}?${params.toString()}`} replace />;
}

export const router = createBrowserRouter([
  // Public landing page. It sits outside <Layout /> so it has no sidebar.
  {
    path: "/",
    element: (
      <Suspense fallback={<LandingLoader />}>
        <LandingPage />
      </Suspense>
    ),
  },
  {
    element: <Layout />,
    children: [
      { path: "/app", element: wrap(Agent) },
      { path: "/about", element: wrap(Home) },
      { path: "/agent", element: wrap(Agent) },
      { path: "/strategies", element: wrap(StrategiesPage) },
      { path: "/strategies/:strategyId", element: wrap(StrategyDetailPage) },
      { path: "/vault", element: <RedirectWithQuery to="/strategies" tab="vault" /> },
      { path: "/accounts", element: wrap(AccountsPage) },
      { path: "/portfolio", element: <RedirectWithQuery to="/accounts" tab="portfolio" /> },
      { path: "/paper-trading", element: <RedirectWithQuery to="/accounts" tab="paper" /> },
      { path: "/runtime", element: <RedirectWithQuery to="/accounts" tab="status" /> },
      { path: "/desk", element: wrap(DeskWorkspacePage) },
      { path: "/desk/edit", element: wrap(DeskEdit) },
      { path: "/desk/runs/:runId", element: wrap(DeskRun) },
      { path: "/reports", element: <RedirectWithQuery to="/desk" tab="backtests" /> },
      { path: "/projects", element: <RedirectWithQuery to="/desk" tab="projects" /> },
      { path: "/projects/:projectId", element: wrap(Projects) },
      { path: "/compare", element: wrap(Compare) },
      { path: "/runs/:runId", element: wrap(RunDetail) },
      { path: "/quant-lab", element: wrap(QuantLabPage) },
      { path: "/edge-lab", element: <RedirectWithQuery to="/quant-lab" tab="edge-stats" /> },
      { path: "/research-lab", element: <RedirectWithQuery to="/quant-lab" tab="robustness" /> },
      { path: "/alpha-zoo", element: <RedirectWithQuery to="/quant-lab" tab="factors" /> },
      { path: "/alpha-zoo/bench", element: wrap(AlphaZoo) },
      { path: "/alpha-zoo/compare", element: wrap(AlphaZoo) },
      { path: "/alpha-zoo/:alphaId", element: wrap(AlphaZoo) },
      { path: "/correlation", element: <RedirectWithQuery to="/quant-lab" tab="correlations" /> },
      { path: "/options", element: wrap(OptionsLab) },
      { path: "/charts", element: wrap(MarketsPage) },
      { path: "/markets", element: <Navigate to="/charts" replace /> },
      { path: "/journal", element: wrap(JournalPage) },
      { path: "/scheduled", element: wrap(Scheduled) },
      { path: "/settings", element: wrap(Settings) },
      { path: "/history-storage", element: <Navigate to="/settings#history-storage" replace /> },
    ],
  },
]);

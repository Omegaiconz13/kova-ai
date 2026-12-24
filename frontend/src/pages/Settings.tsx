import { useEffect, useState } from "react";
import {
  Cpu,
  Database,
  HardDrive,
  MessagesSquare,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useInRouterContext, useLocation, useNavigate } from "react-router";
import {
  CUSTOM_PROVIDER_PREFIX,
  ModelsSettingsPanel,
} from "@/components/settings/ModelsSettingsPanel";
import { DataMarketsPanel } from "@/components/settings/DataMarketsPanel";
import { ChannelSettings } from "@/components/settings/ChannelSettings";
import { SystemStoragePanel } from "@/components/settings/SystemStoragePanel";
import { CustomProviderManager } from "@/components/settings/CustomProviderManager";
import { PageHelp } from "@/components/layout/PageHelp";
import { cn } from "@/lib/utils";

const SETTINGS_TABS = [
  { id: "models", labelKey: "settings.tabs.models", icon: Cpu },
  { id: "data", labelKey: "settings.tabs.data", icon: Database },
  { id: "channels", labelKey: "settings.tabs.channels", icon: MessagesSquare },
  { id: "system", labelKey: "settings.tabs.system", icon: HardDrive },
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];
const SETTINGS_TAB_IDS = SETTINGS_TABS.map((tab) => tab.id);

function parseSettingsTab(value: string | null): SettingsTab {
  return value && (SETTINGS_TAB_IDS as readonly string[]).includes(value)
    ? (value as SettingsTab)
    : "models";
}

interface SettingsViewProps {
  navigate?: (to: string) => void;
  location?: { pathname: string; search: string };
}

function SettingsView({ navigate, location }: SettingsViewProps) {
  const { t } = useTranslation();
  const [modelsRefreshToken, setModelsRefreshToken] = useState(0);
  const [selectedProviderValue, setSelectedProviderValue] = useState("");
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    if (typeof window === "undefined") return "models";
    if (window.location.hash === "#history-storage") return "system";
    return parseSettingsTab(new URLSearchParams(window.location.search).get("tab"));
  });
  const [pendingHistoryScroll, setPendingHistoryScroll] = useState(() =>
    typeof window !== "undefined" && window.location.hash === "#history-storage",
  );

  useEffect(() => {
    const readLocation = () => {
      if (window.location.hash === "#history-storage") {
        setActiveTab("system");
        setPendingHistoryScroll(true);
        return;
      }
      setActiveTab(parseSettingsTab(new URLSearchParams(window.location.search).get("tab")));
    };
    const onHashChange = () => {
      if (window.location.hash === "#history-storage") {
        setActiveTab("system");
        setPendingHistoryScroll(true);
      }
    };
    window.addEventListener("popstate", readLocation);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("popstate", readLocation);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    if (!pendingHistoryScroll || activeTab !== "system") return;
    const timer = window.setTimeout(() => {
      document.getElementById("history-storage")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      setPendingHistoryScroll(false);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [activeTab, pendingHistoryScroll]);

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    setPendingHistoryScroll(false);
    const params = new URLSearchParams(location?.search ?? window.location.search);
    params.set("tab", tab);
    const target = `${location?.pathname ?? window.location.pathname}?${params.toString()}`;
    if (navigate) navigate(target);
    else window.history.replaceState(null, "", target);
  };

  const panelClass = "min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

  return (
    <div className="dark min-h-[calc(100vh-3rem)] bg-black text-foreground">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{t("settings.title")}</h1>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{t("settings.subtitle")}</p>
        </header>

        <PageHelp className="mt-4 rounded-xl border border-border bg-card/40" />

        <div className="mt-6 lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-10">
          <nav
            aria-label={t("settings.tabs.label")}
            className="sticky top-0 z-20 -mx-4 mb-6 border-b border-border bg-black/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 lg:mx-0 lg:mb-0 lg:self-start lg:border-b-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none"
          >
            <p className="mb-3 hidden text-xs font-medium uppercase tracking-wide text-muted-foreground lg:block">
              {t("settings.tabs.label")}
            </p>
            <div
              role="tablist"
              aria-label={t("settings.tabs.label")}
              className="flex gap-2 overflow-x-auto lg:flex-col lg:gap-2 lg:overflow-visible lg:border-e lg:border-border lg:pe-6"
            >
              {SETTINGS_TABS.map(({ id, labelKey, icon: Icon }) => {
                const selected = activeTab === id;
                return (
                  <button
                    key={id}
                    id={`settings-tab-${id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`settings-panel-${id}`}
                    onClick={() => selectTab(id)}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-3 rounded-xl px-4 py-3 text-start text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:w-full",
                      selected
                        ? "bg-muted font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <Icon className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    {t(labelKey)}
                  </button>
                );
              })}
            </div>
          </nav>

          <div className="min-w-0">
            <div
              id="settings-panel-models"
              role="tabpanel"
              aria-labelledby="settings-tab-models"
              hidden={activeTab !== "models"}
              className={panelClass}
            >
              <div className="space-y-8">
                <ModelsSettingsPanel
                  refreshToken={modelsRefreshToken}
                  onSelectionChange={setSelectedProviderValue}
                />
                {selectedProviderValue.startsWith(CUSTOM_PROVIDER_PREFIX) ? (
                  <CustomProviderManager onActivated={() => setModelsRefreshToken((value) => value + 1)} />
                ) : null}
              </div>
            </div>

            <div
              id="settings-panel-data"
              role="tabpanel"
              aria-labelledby="settings-tab-data"
              hidden={activeTab !== "data"}
              className={panelClass}
            >
              <DataMarketsPanel />
            </div>

            <div
              id="settings-panel-channels"
              role="tabpanel"
              aria-labelledby="settings-tab-channels"
              hidden={activeTab !== "channels"}
              className={panelClass}
            >
              <ChannelSettings />
            </div>

            <div
              id="settings-panel-system"
              role="tabpanel"
              aria-labelledby="settings-tab-system"
              hidden={activeTab !== "system"}
              className={panelClass}
            >
              <SystemStoragePanel />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function RoutedSettings() {
  const navigate = useNavigate();
  const location = useLocation();
  return <SettingsView navigate={navigate} location={location} />;
}

export function Settings() {
  const inRouter = useInRouterContext();
  return inRouter ? <RoutedSettings /> : <SettingsView />;
}

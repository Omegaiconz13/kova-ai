import { useState, type FormEvent } from "react";
import { ArrowRight, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useInRouterContext } from "react-router";
import { toast } from "sonner";
import { AppearanceSettings } from "@/components/settings/AppearanceSettings";
import { HistoryStorageSettings } from "@/components/settings/HistoryStorageSettings";
import { TimeDisplaySettings } from "@/components/settings/TimeDisplaySettings";
import { SoftwareUpdateSettings } from "@/components/settings/SoftwareUpdateSettings";
import {
  cardClass,
  fieldClass,
  hintClass,
  labelClass,
  primaryButtonClass,
  sectionHeadingClass,
} from "@/components/settings/settingsUi";
import { getApiAuthKey, setApiAuthKey } from "@/lib/apiAuth";
import { cn } from "@/lib/utils";

export function SystemStoragePanel() {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const isDesktop = window.vibeDesktop?.isDesktop === true;
  const [localApiKey, setLocalApiKeyState] = useState(() => getApiAuthKey());

  const submitLocalApiKey = (event: FormEvent) => {
    event.preventDefault();
    setApiAuthKey(localApiKey);
    toast.success(t("settings.localApiKeySaved"));
    window.location.reload();
  };

  const aboutClass = cn(
    cardClass,
    "group flex flex-wrap items-center justify-between gap-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
  );
  const aboutContent = (
    <>
      <div className="space-y-1">
        <h2 className={sectionHeadingClass}>{t("layout.about")}</h2>
        <p className={hintClass}>{t("app.version")}</p>
      </div>
      <ArrowRight
        className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
        aria-hidden="true"
      />
    </>
  );

  return (
    <div className="space-y-6">
      <HistoryStorageSettings />

      <div className="grid gap-6 lg:grid-cols-2">
        <TimeDisplaySettings />
        {!isDesktop ? (
          <section className={cardClass}>
            <form onSubmit={submitLocalApiKey} className="space-y-4">
              <div className="space-y-1">
                <h2 className={sectionHeadingClass}>{t("settings.localApiAccess")}</h2>
                <p className={hintClass}>{t("settings.localApiAccessDesc")}</p>
              </div>
              <label className="grid gap-2">
                <span className={labelClass}>{t("settings.serverApiKey")}</span>
                <input
                  type="password"
                  value={localApiKey}
                  onChange={(event) => setLocalApiKeyState(event.target.value)}
                  className={fieldClass}
                  placeholder={t("settings.storedInBrowser")}
                  autoComplete="current-password"
                />
                <span className={hintClass}>{t("settings.storedInBrowser")}</span>
              </label>
              <button type="submit" className={primaryButtonClass}>
                <Save className="h-4 w-4" aria-hidden="true" />
                {t("settings.save")}
              </button>
            </form>
          </section>
        ) : null}
      </div>

      <AppearanceSettings />

      <SoftwareUpdateSettings />

      {inRouter ? (
        <Link to="/about" className={aboutClass}>
          {aboutContent}
        </Link>
      ) : (
        <a href="/about" className={aboutClass}>
          {aboutContent}
        </a>
      )}
    </div>
  );
}

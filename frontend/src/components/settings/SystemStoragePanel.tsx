import { useState, type FormEvent } from "react";
import { Save } from "lucide-react";
import { useTranslation } from "react-i18next";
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

export function SystemStoragePanel() {
  const { t } = useTranslation();
  const isDesktop = window.vibeDesktop?.isDesktop === true;
  const [localApiKey, setLocalApiKeyState] = useState(() => getApiAuthKey());

  const submitLocalApiKey = (event: FormEvent) => {
    event.preventDefault();
    setApiAuthKey(localApiKey);
    toast.success(t("settings.localApiKeySaved"));
    window.location.reload();
  };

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
    </div>
  );
}

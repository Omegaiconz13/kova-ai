import { useTranslation } from "react-i18next";
import { Languages, Moon, Palette, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDarkMode } from "@/hooks/useDarkMode";
import { SUPPORTED_LANGUAGES } from "@/i18n";
import {
  cardClass,
  fieldClass,
  hintClass,
  labelClass,
  sectionHeadingClass,
} from "@/components/settings/settingsUi";

/** App-wide theme and interface language, also reachable from the sidebar footer. */
export function AppearanceSettings() {
  const { t, i18n } = useTranslation();
  const { dark, toggle } = useDarkMode();
  const currentLanguage =
    SUPPORTED_LANGUAGES.find((language) => language.code === i18n.language) ??
    SUPPORTED_LANGUAGES.find((language) => i18n.languages?.includes(language.code)) ??
    SUPPORTED_LANGUAGES[0];
  const themeOptions = [
    { id: "dark", label: t("layout.dark"), icon: Moon, selected: dark },
    { id: "light", label: t("layout.light"), icon: Sun, selected: !dark },
  ] as const;

  return (
    <section className={cardClass}>
      <div className="flex items-center gap-2">
        <Palette className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <h2 className={sectionHeadingClass}>{t("settings.appearance.title")}</h2>
      </div>
      <p className={`mt-1 ${hintClass}`}>{t("settings.appearance.description")}</p>
      <div className="mt-4 grid gap-4">
        <div className="grid gap-2">
          <span className={labelClass}>{t("settings.appearance.theme")}</span>
          <div
            role="radiogroup"
            aria-label={t("settings.appearance.theme")}
            className="grid grid-cols-2 gap-2"
          >
            {themeOptions.map(({ id, label, icon: Icon, selected }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  if (!selected) toggle();
                }}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-start text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  selected
                    ? "border-primary/40 bg-primary/5 text-foreground"
                    : "border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-primary" : "border-muted-foreground/40",
                  )}
                  aria-hidden="true"
                >
                  {selected ? <span className="h-1.5 w-1.5 rounded-full bg-primary" /> : null}
                </span>
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="grid gap-2">
          <span className={labelClass}>
            <Languages className="me-1 inline h-3.5 w-3.5" aria-hidden="true" />
            {t("layout.language")}
          </span>
          <select
            value={currentLanguage.code}
            onChange={(event) => {
              void i18n.changeLanguage(event.target.value);
            }}
            className={fieldClass}
          >
            {SUPPORTED_LANGUAGES.map((language) => (
              <option key={language.code} value={language.code}>
                {language.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}

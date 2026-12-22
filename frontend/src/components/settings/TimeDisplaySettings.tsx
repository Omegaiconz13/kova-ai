import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { setBarTimeMode, useBarTimeMode, type BarTimeMode } from "@/lib/barTime";
import { cardClass, hintClass, sectionHeadingClass } from "@/components/settings/settingsUi";

const MODES: BarTimeMode[] = ["local", "exchange"];

/** Chooses whether intraday bar times show on the viewer's clock or the exchange's. */
export function TimeDisplaySettings() {
  const { t } = useTranslation();
  const mode = useBarTimeMode();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section className={cardClass}>
      <div className="flex items-center gap-2">
        <Clock className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <h2 className={sectionHeadingClass}>{t("settings.timeDisplay.title")}</h2>
      </div>
      <p className={`mt-1 ${hintClass}`}>{t("settings.timeDisplay.description")}</p>
      <div role="radiogroup" aria-label={t("settings.timeDisplay.title")} className="mt-4 grid gap-2">
        {MODES.map((option) => {
          const selected = mode === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setBarTimeMode(option)}
              className={cn(
                "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-start text-sm transition-colors",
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
              {option === "local"
                ? t("settings.timeDisplay.local", { zone })
                : t("settings.timeDisplay.exchange")}
            </button>
          );
        })}
      </div>
    </section>
  );
}

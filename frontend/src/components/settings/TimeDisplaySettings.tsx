import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { setBarTimeMode, useBarTimeMode, type BarTimeMode } from "@/lib/barTime";

const MODES: BarTimeMode[] = ["local", "exchange"];

/** Chooses whether intraday bar times show on the viewer's clock or the exchange's. */
export function TimeDisplaySettings() {
  const { t } = useTranslation();
  const mode = useBarTimeMode();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="mb-1 flex items-center gap-2">
        <Clock className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <h2 className="text-base font-medium">{t("settings.timeDisplay.title")}</h2>
      </div>
      <p className="mb-4 text-sm leading-relaxed text-muted-foreground">{t("settings.timeDisplay.description")}</p>
      <div role="radiogroup" aria-label={t("settings.timeDisplay.title")} className="flex flex-col gap-2">
        {MODES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={mode === option}
            onClick={() => setBarTimeMode(option)}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-3 py-2 text-start text-sm transition-colors",
              mode === option
                ? "border-border bg-muted text-foreground"
                : "border-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground",
            )}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                mode === option ? "bg-primary" : "bg-border",
              )}
              aria-hidden="true"
            />
            {option === "local"
              ? t("settings.timeDisplay.local", { zone })
              : t("settings.timeDisplay.exchange")}
          </button>
        ))}
      </div>
    </section>
  );
}

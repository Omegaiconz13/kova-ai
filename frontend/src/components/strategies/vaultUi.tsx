import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { vaultLanguageLabel, vaultStatusKey, vaultStatusTone } from "@/lib/vault";

export function VaultStatusBadge({ status, className }: { status: string; className?: string }) {
  const { t } = useTranslation();
  const tone = vaultStatusTone(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium",
        tone === "positive" && "border-positive/30 bg-positive/10 text-positive",
        tone === "warning" && "border-warning/30 bg-warning/10 text-warning",
        tone === "muted" && "border-border bg-muted/50 text-muted-foreground",
        className,
      )}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          tone === "positive" ? "bg-positive" : tone === "warning" ? "bg-warning" : "bg-muted-foreground",
        )}
        aria-hidden="true"
      />
      {t(vaultStatusKey(status) as never)}
    </span>
  );
}

export function VaultLanguageBadge({ language, className }: { language: string; className?: string }) {
  return (
    <span
      className={cn(
        "rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground",
        className,
      )}
    >
      {vaultLanguageLabel(language)}
    </span>
  );
}

export function VaultCodeBlock({
  source,
  maxLines = 400,
  className,
}: {
  source: string;
  maxLines?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const lines = useMemo(() => source.replace(/\r\n/g, "\n").split("\n"), [source]);
  const visible = showAll ? lines : lines.slice(0, maxLines);

  return (
    <div className={cn("overflow-hidden rounded-lg border border-border bg-[#070708]", className)}>
      <div className="max-h-[440px] overflow-auto">
        <pre dir="ltr" className="min-w-max py-2 font-mono text-[11.5px] leading-5">
          {visible.map((line, index) => (
            <div key={index} className="flex">
              <span className="sticky left-0 w-11 shrink-0 select-none bg-[#070708] pe-3 text-end text-muted-foreground/50">
                {index + 1}
              </span>
              <code className="whitespace-pre pe-4 text-foreground/90">{line || " "}</code>
            </div>
          ))}
        </pre>
      </div>
      {lines.length > maxLines ? (
        <div className="border-t border-border px-3 py-2">
          <button
            type="button"
            onClick={() => setShowAll((value) => !value)}
            className="text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {showAll
              ? t("strategies.vault.showFewerLines")
              : t("strategies.vault.showAllLines", { count: lines.length })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

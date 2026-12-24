import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  vaultDescriptionPreview,
  vaultLanguageLabel,
  vaultStatusKey,
  vaultStatusTone,
  type VaultStrategySummary,
} from "@/lib/vault";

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

export function MetaItem({
  label,
  value,
  mono,
  className,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 break-words text-xs text-foreground", mono && "font-mono text-[11px]")}>
        {value}
      </dd>
    </div>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

export function JsonBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</h3>
      <pre
        dir="ltr"
        className="mt-2 overflow-x-auto rounded-lg border border-border bg-[#070708] p-3 font-mono text-[11px] leading-5 text-foreground/90"
      >
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

export function WarningsList({ warnings }: { warnings: string[] }) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-warning">
        {t("strategies.vault.warnings")}
      </h3>
      <ul className="mt-1.5 list-disc space-y-1 ps-4 text-[11px] text-muted-foreground">
        {warnings.map((warning, index) => (
          <li key={index}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}

export function ValidationCheck({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
        ok ? "border-positive/25 bg-positive/5 text-foreground" : "border-danger/30 bg-danger/5 text-foreground",
      )}
    >
      {ok ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-positive" aria-hidden="true" />
      ) : (
        <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
      )}
      <span className="truncate">{label}</span>
    </div>
  );
}

export interface FilterOption {
  value: string;
  label: string;
}

export function FilterSelect({
  label,
  allLabel,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  allLabel: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="block min-w-0">
      <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="mt-1 w-full truncate rounded-md border border-border bg-background px-2.5 py-1.5 text-xs focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
      >
        <option value="">{allLabel}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function VaultRow({
  item,
  selected,
  onSelect,
}: {
  item: VaultStrategySummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const preview = vaultDescriptionPreview(item.description);

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "w-full rounded-xl border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          selected
            ? "border-[#38BDF8]/50 bg-[#38BDF8]/[0.07]"
            : "border-transparent hover:border-border hover:bg-muted/30",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="line-clamp-2 text-[13px] font-medium leading-snug">{item.name}</span>
          <VaultStatusBadge status={item.status} className="shrink-0" />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span>{item.author || "—"}</span>
          <span aria-hidden="true">·</span>
          <span>{vaultLanguageLabel(item.language)}</span>
          {item.source_lines ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t("strategies.vault.lines", { count: item.source_lines })}</span>
            </>
          ) : null}
        </div>
        {preview ? (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground/90">
            {preview}
          </p>
        ) : null}
        {item.status !== "translated" && item.reason ? (
          <p className="mt-1.5 line-clamp-1 text-[11px] text-warning/90">{item.reason}</p>
        ) : null}
        {item.indicators?.length ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {item.indicators.slice(0, 4).map((tag) => (
              <span
                key={tag}
                className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              >
                {tag}
              </span>
            ))}
          </div>
        ) : null}
      </button>
    </li>
  );
}

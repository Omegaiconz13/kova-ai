import { cn } from "@/lib/utils";
import { formatAsOf, formatDateTime } from "@/lib/format";

export type DataProvenanceProps = {
  /** Where the data came from, e.g. "backend", "Quant Vault", "local journal". */
  source?: string | null;
  /** When the data was produced or last refreshed. */
  asOf?: string | number | Date | null;
  /** Optional short label before the source, e.g. "Bars" or "Quote". */
  label?: string;
  /** Show a live dot for streaming data. */
  live?: boolean;
  className?: string;
};

function toIso(value: string | number | Date | null | undefined): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * The house-standard source/as-of stamp for a group of numbers. Every data
 * surface that has provenance renders this next to its values so the reader
 * can see where the numbers came from and when they were true.
 */
export function DataProvenance({
  source,
  asOf,
  label,
  live = false,
  className,
}: DataProvenanceProps) {
  const iso = toIso(asOf);
  const sourceText = source?.trim();
  if (!sourceText && !iso && !label) return null;
  return (
    <span
      data-data-provenance=""
      className={cn(
        "inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10.5px] leading-4 tabular-nums text-muted-foreground",
        className,
      )}
    >
      {live ? (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-positive" aria-hidden="true" />
      ) : null}
      {label ? <span className="font-sans font-medium text-foreground/80">{label}</span> : null}
      {sourceText ? <span className="min-w-0 break-words">Source: {sourceText}</span> : null}
      {iso ? (
        <time dateTime={iso} title={formatDateTime(iso)}>
          {formatAsOf(iso)}
        </time>
      ) : null}
    </span>
  );
}

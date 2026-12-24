import i18n from "@/i18n";
import { formatNumber } from "@/lib/format";
import {
  CORR_NEGATIVE,
  CORR_POSITIVE,
  rankCorrelationPairs,
  type CorrelationPair,
} from "@/lib/correlation";

interface Props {
  labels: string[];
  matrix: (number | null)[][];
  selectedPair: [string, string] | null;
  onSelectPair: (a: string, b: string) => void;
  limit?: number;
}

function isSamePair(pair: CorrelationPair, selected: [string, string] | null): boolean {
  if (!selected) return false;
  return (pair.a === selected[0] && pair.b === selected[1]) || (pair.a === selected[1] && pair.b === selected[0]);
}

export function CorrelationPairRanking({ labels, matrix, selectedPair, onSelectPair, limit = 5 }: Props) {
  const { correlated, antiCorrelated } = rankCorrelationPairs(labels, matrix, limit);
  const groups = [
    {
      key: "correlated",
      title: i18n.t("correlation.rankedCorrelated"),
      empty: i18n.t("correlation.rankedEmptyCorrelated"),
      pairs: correlated,
    },
    {
      key: "anti",
      title: i18n.t("correlation.rankedAntiCorrelated"),
      empty: i18n.t("correlation.rankedEmptyAntiCorrelated"),
      pairs: antiCorrelated,
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.key}>
          <h4 className="text-xs font-medium text-muted-foreground">{group.title}</h4>
          {group.pairs.length === 0 ? (
            <p className="mt-1.5 text-xs text-muted-foreground/80">{group.empty}</p>
          ) : (
            <ul className="mt-1.5 flex flex-col gap-0.5">
              {group.pairs.map((pair) => {
                const selected = isSamePair(pair, selectedPair);
                const color = pair.r >= 0 ? CORR_POSITIVE : CORR_NEGATIVE;
                const magnitude = Math.min(1, Math.abs(pair.r));
                return (
                  <li key={`${pair.a}-${pair.b}`}>
                    <button
                      type="button"
                      onClick={() => onSelectPair(pair.a, pair.b)}
                      aria-pressed={selected}
                      className={`flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                        selected
                          ? "border-primary/60 bg-primary/10"
                          : "border-transparent hover:border-border hover:bg-muted/60"
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                        {pair.a} <span className="text-muted-foreground">·</span> {pair.b}
                      </span>
                      <span className="relative h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:w-20" aria-hidden>
                        <span className="absolute inset-y-0 left-1/2 w-px bg-border" />
                        <span
                          className="absolute inset-y-0 rounded-full"
                          style={{
                            width: `${magnitude * 50}%`,
                            left: pair.r >= 0 ? "50%" : `${50 - magnitude * 50}%`,
                            background: color,
                          }}
                        />
                      </span>
                      <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums" style={{ color }}>
                        {formatNumber(pair.r, { digits: 2, signed: true })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

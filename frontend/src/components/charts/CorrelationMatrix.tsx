import { useEffect, useRef } from "react";
import i18n from "@/i18n";
import { getChartTheme } from "@/lib/chart-theme";
import { escapeHtml } from "@/lib/escapeHtml";
import { useChartLifecycle } from "@/hooks/useChartLifecycle";
import { echarts } from "@/lib/echarts";
import {
  CORR_DIAGONAL,
  CORR_SELECTED,
  CORR_STOPS,
  correlationColor,
  correlationTextColor,
} from "@/lib/correlation";

interface Props {
  labels: string[];
  matrix: (number | null)[][];
  height?: number;
  selectedPair?: [string, string] | null;
  onSelectPair?: (a: string, b: string) => void;
}

interface HeatmapItemStyle {
  color: string;
  opacity?: number;
  borderColor?: string;
  borderWidth?: number;
}

interface HeatmapItem {
  value: [number, number, number];
  label: { color: string };
  itemStyle?: HeatmapItemStyle;
}

export function CorrelationMatrix({ labels, matrix, height = 500, selectedPair = null, onSelectPair }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useChartLifecycle(ref, () => {
    const t = getChartTheme();
    const selected = selectedPair
      ? new Set([`${selectedPair[0]}\u0000${selectedPair[1]}`, `${selectedPair[1]}\u0000${selectedPair[0]}`])
      : null;

    // Build heatmap data: [xIdx, yIdx, value] with explicit dark-theme cell
    // colours and per-cell label colour. Undefined pairs (null — zero-variance
    // leg such as a halted series) are missing evidence, not 0.0: render them
    // as a muted "—" cell instead of cooling the heatmap with a fabricated
    // "no linear relationship" reading. The diagonal is muted so the eye lands
    // on the off-diagonal pairs that carry information.
    const data: HeatmapItem[] = [];
    for (let i = 0; i < labels.length; i++) {
      for (let j = 0; j < labels.length; j++) {
        const raw = matrix[i]?.[j] ?? null;
        if (raw === null) {
          data.push({ value: [j, i, 0], label: { color: t.textColor }, itemStyle: { color: t.gridColor, opacity: 0.6 } });
          continue;
        }
        const val = parseFloat(raw.toFixed(4));
        const isDiagonal = i === j;
        const isSelected = !isDiagonal && selected !== null && selected.has(`${labels[i]}\u0000${labels[j]}`);
        const itemStyle: HeatmapItemStyle = isDiagonal
          ? { color: CORR_DIAGONAL, borderColor: t.gridColor, borderWidth: 1 }
          : { color: correlationColor(val) };
        if (isSelected) {
          itemStyle.borderColor = CORR_SELECTED;
          itemStyle.borderWidth = 2;
        }
        data.push({
          value: [j, i, val],
          label: { color: isDiagonal ? t.textColor : correlationTextColor(val) },
          itemStyle,
        });
      }
    }

    return {
      backgroundColor: "transparent",
      tooltip: {
        position: "top",
        backgroundColor: t.tooltipBg,
        borderColor: t.tooltipBorder,
        textStyle: { color: t.tooltipText, fontSize: 12 },
        formatter: (params: unknown) => {
          const p = params as { data: { value: [number, number, number] } };
          const [x, y, v] = p.data.value;
          const rawCell = matrix[y]?.[x] ?? null;
          const rText = rawCell === null ? i18n.t("charts.correlationUndefined") : v.toFixed(4);
          return `<b>${escapeHtml(labels[x] ?? "")}</b> vs <b>${escapeHtml(labels[y] ?? "")}</b><br/>r = <b>${escapeHtml(rText)}</b>`;
        },
      },
      // ECharts 6 requires a visualMap on heatmap series; the visible legend is
      // rendered in HTML above the chart, so keep this one hidden. Per-cell
      // itemStyle colours still override it for the diagonal and missing cells.
      visualMap: {
        show: false,
        min: -1,
        max: 1,
        inRange: { color: [...CORR_STOPS] },
      },
      grid: { left: 8, right: 12, top: 8, bottom: 8, containLabel: true },
      xAxis: {
        type: "category",
        data: labels,
        axisLabel: {
          color: t.textColor,
          fontSize: 11,
          rotate: labels.length > 4 ? 30 : 0,
          interval: 0,
        },
        axisLine: { lineStyle: { color: t.axisColor } },
        splitArea: { show: false },
      },
      yAxis: {
        type: "category",
        data: labels,
        axisLabel: { color: t.textColor, fontSize: 11, interval: 0 },
        axisLine: { lineStyle: { color: t.axisColor } },
        splitArea: { show: false },
      },
      series: [
        {
          name: "Correlation",
          type: "heatmap",
          data,
          label: {
            show: true,
            fontSize: labels.length <= 8 ? 11 : labels.length <= 14 ? 10 : 9,
            fontFamily: "JetBrains Mono, ui-monospace, monospace",
            formatter: (params: unknown) => {
              const p = params as { value: [number, number, number] };
              const [x, y] = p.value;
              const rawCell = matrix[y]?.[x] ?? null;
              return rawCell === null ? "—" : p.value[2].toFixed(2);
            },
          },
          emphasis: {
            itemStyle: { borderColor: CORR_SELECTED, borderWidth: 1 },
          },
        },
      ],
    };
  }, [labels, matrix, selectedPair]);

  useEffect(() => {
    const node = ref.current;
    if (!node || !onSelectPair) return;
    const chart = echarts.getInstanceByDom(node);
    if (!chart) return;
    const handler = (params: unknown) => {
      const value = (params as { data?: { value?: [number, number, number] } }).data?.value;
      if (!value) return;
      const [x, y] = value;
      if (x === y) return;
      const a = labels[x];
      const b = labels[y];
      if (a && b) onSelectPair(a, b);
    };
    chart.on("click", handler);
    return () => {
      chart.off("click", handler);
    };
  }, [labels, matrix, onSelectPair]);

  if (labels.length === 0 || matrix.length === 0) {
    return <div className="text-muted-foreground text-sm p-4">{i18n.t("charts.noCorrelationData")}</div>;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="font-mono tabular-nums">−1</span>
        <span>{i18n.t("correlation.legendOpposite")}</span>
        <span
          aria-hidden
          className="mx-1 h-2 w-28 rounded-full sm:w-40"
          style={{ background: `linear-gradient(90deg, ${CORR_STOPS.join(", ")})` }}
        />
        <span>{i18n.t("correlation.legendTogether")}</span>
        <span className="font-mono tabular-nums">+1</span>
      </div>
      <div
        ref={ref}
        role="img"
        aria-label={i18n.t("correlation.heatmapAria", { n: labels.length })}
        style={{ height }}
      />
    </div>
  );
}

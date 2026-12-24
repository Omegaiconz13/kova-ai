import { useRef } from "react";
import i18n from "@/i18n";
import { getChartTheme } from "@/lib/chart-theme";
import { escapeHtml } from "@/lib/escapeHtml";
import { useChartLifecycle } from "@/hooks/useChartLifecycle";
import type { LinearFit } from "@/lib/correlation";

export interface ScatterPoint {
  date: string;
  x: number;
  y: number;
}

interface Props {
  points: ScatterPoint[];
  fit: LinearFit | null;
  labelA: string;
  labelB: string;
  height?: number;
}

export function ReturnScatterChart({ points, fit, labelA, labelB, height = 260 }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useChartLifecycle(ref, () => {
    const t = getChartTheme();
    const pointsLabel = i18n.t("correlation.scatterPoints");
    const fitLabel = i18n.t("correlation.scatterFit");
    const scatterData = points.map((p) => [
      parseFloat((p.x * 100).toFixed(3)),
      parseFloat((p.y * 100).toFixed(3)),
      p.date,
    ]);
    let fitData: [number, number][] = [];
    if (fit && points.length >= 2) {
      const xs = points.map((p) => p.x);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      fitData = [
        [parseFloat((minX * 100).toFixed(3)), parseFloat(((fit.intercept + fit.slope * minX) * 100).toFixed(3))],
        [parseFloat((maxX * 100).toFixed(3)), parseFloat(((fit.intercept + fit.slope * maxX) * 100).toFixed(3))],
      ];
    }
    return {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "item",
        backgroundColor: t.tooltipBg,
        borderColor: t.tooltipBorder,
        textStyle: { color: t.tooltipText, fontSize: 11 },
        formatter: (raw: unknown) => {
          const p = raw as { seriesType?: string; value?: [number, number, string] };
          if (p.seriesType !== "scatter" || !p.value) return "";
          const [x, y, date] = p.value;
          return `<b>${escapeHtml(date ?? "")}</b>`
            + `<br/>${escapeHtml(labelA)}: <b>${x.toFixed(2)}%</b>`
            + `<br/>${escapeHtml(labelB)}: <b>${y.toFixed(2)}%</b>`;
        },
      },
      legend: {
        data: [pointsLabel, fitLabel],
        textStyle: { color: t.textColor, fontSize: 11 },
        right: 8,
        top: 0,
        itemWidth: 10,
        itemHeight: 10,
      },
      grid: { left: 8, right: 16, top: 32, bottom: 34, containLabel: true },
      xAxis: {
        type: "value",
        name: labelA,
        nameLocation: "middle",
        nameGap: 22,
        nameTextStyle: { color: t.textColor, fontSize: 11 },
        axisLabel: { color: t.textColor, fontSize: 10, formatter: (value: number) => `${value.toFixed(1)}%` },
        axisLine: { lineStyle: { color: t.axisColor } },
        splitLine: { lineStyle: { color: t.gridColor } },
      },
      yAxis: {
        type: "value",
        name: labelB,
        nameLocation: "middle",
        nameGap: 34,
        nameTextStyle: { color: t.textColor, fontSize: 11 },
        axisLabel: { color: t.textColor, fontSize: 10, formatter: (value: number) => `${value.toFixed(1)}%` },
        axisLine: { lineStyle: { color: t.axisColor } },
        splitLine: { lineStyle: { color: t.gridColor } },
      },
      series: [
        {
          name: pointsLabel,
          type: "scatter",
          data: scatterData,
          symbolSize: 6,
          itemStyle: { color: t.infoColor, opacity: 0.7 },
          emphasis: { itemStyle: { opacity: 1, borderColor: "#FFFFFF", borderWidth: 1 } },
        },
        {
          name: fitLabel,
          type: "line",
          data: fitData,
          symbol: "none",
          silent: true,
          itemStyle: { color: t.warningColor },
          lineStyle: { color: t.warningColor, width: 2 },
        },
      ],
    };
  }, [points, fit, labelA, labelB]);

  return (
    <div
      ref={ref}
      role="img"
      aria-label={i18n.t("correlation.scatterAria", { a: labelA, b: labelB, n: points.length })}
      style={{ height }}
    />
  );
}

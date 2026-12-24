import { useRef } from "react";
import i18n from "@/i18n";
import { getChartTheme } from "@/lib/chart-theme";
import { escapeHtml } from "@/lib/escapeHtml";
import { useChartLifecycle } from "@/hooks/useChartLifecycle";
import { formatNumber } from "@/lib/format";

interface Props {
  dates: string[];
  values: (number | null)[];
  window: number;
  staticCorrelation: number | null;
  labelA: string;
  labelB: string;
  height?: number;
}

export function RollingCorrelationChart({ dates, values, window, staticCorrelation, labelA, labelB, height = 260 }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useChartLifecycle(ref, () => {
    const t = getChartTheme();
    const rollingLabel = i18n.t("correlation.rollingSeries", { window });
    const staticLabel = i18n.t("correlation.rollingStaticLine");
    const validCount = values.filter((value) => value !== null).length;
    const markLines: Record<string, unknown>[] = [
      {
        yAxis: 0,
        lineStyle: { color: t.axisColor, type: "dashed", width: 1 },
        label: { show: false },
      },
    ];
    if (staticCorrelation !== null) {
      markLines.push({
        yAxis: staticCorrelation,
        lineStyle: { color: t.warningColor, type: "dashed", width: 1 },
        label: {
          formatter: `${staticLabel} ${formatNumber(staticCorrelation, { digits: 2, signed: true })}`,
          position: "insideStartTop",
          fontSize: 10,
          color: t.warningColor,
        },
      });
    }
    return {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: t.tooltipBg,
        borderColor: t.tooltipBorder,
        textStyle: { color: t.tooltipText, fontSize: 11 },
        formatter: (raw: unknown) => {
          const params = raw as Array<{ dataIndex?: number }>;
          if (!Array.isArray(params) || !params.length) return "";
          const index = params[0].dataIndex ?? 0;
          return `<b>${escapeHtml(dates[index] ?? "")}</b><br/>${escapeHtml(rollingLabel)}: <b>${formatNumber(values[index], { digits: 3, signed: true })}</b>`;
        },
      },
      grid: { left: 8, right: 12, top: 24, bottom: 8, containLabel: true },
      xAxis: {
        type: "category",
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: t.axisColor } },
        axisLabel: { color: t.textColor, fontSize: 10, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        min: -1,
        max: 1,
        interval: 0.5,
        axisLabel: { color: t.textColor, fontSize: 10, formatter: (value: number) => value.toFixed(1) },
        splitLine: { lineStyle: { color: t.gridColor } },
      },
      series: [
        {
          name: rollingLabel,
          type: "line",
          data: values.map((value) => (value === null ? null : parseFloat(value.toFixed(4)))),
          smooth: false,
          // A single valid observation has no line segment; show its marker.
          symbol: "circle",
          symbolSize: 6,
          showSymbol: validCount <= 2,
          connectNulls: false,
          itemStyle: { color: t.infoColor },
          lineStyle: { color: t.infoColor, width: 2 },
          areaStyle: { color: `${t.infoColor}1F` },
          markLine: {
            silent: true,
            symbol: "none",
            data: markLines,
          },
        },
      ],
    };
  }, [dates, values, window, staticCorrelation, labelA, labelB]);

  return (
    <div
      ref={ref}
      role="img"
      aria-label={i18n.t("correlation.rollingAria", { window, a: labelA, b: labelB, n: dates.length })}
      style={{ height }}
    />
  );
}

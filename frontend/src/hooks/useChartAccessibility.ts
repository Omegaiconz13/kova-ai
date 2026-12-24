import { useEffect, useState, type RefObject } from "react";
import type { VelaPineChartHandle } from "@/components/charts/VelaPineChart";
import {
  MAX_VISIBLE_CANDLES,
  clampVisibleRange,
  resetRange,
  zoomRange,
  type ChartBar,
  type TimeRange,
} from "@/lib/chartAccessibility";
import { KOVA_STATUS_EVENT } from "@/lib/velaKovaProvider";

/**
 * Chart -> accessibility layer bridge: normalized bars, the visible range kept
 * within MAX_VISIBLE_CANDLES, provenance (source/as-of) and keyboard zoom.
 */
export function useChartAccessibility(
  chartRef: RefObject<VelaPineChartHandle | null>,
  chartReady: boolean,
) {
  const [chartBars, setChartBars] = useState<ChartBar[]>([]);
  const [visibleRange, setVisibleRange] = useState<TimeRange | null>(null);
  const [chartSource, setChartSource] = useState<string | null>(null);
  const [chartAsOf, setChartAsOf] = useState<number | null>(null);

  useEffect(() => {
    if (!chartReady) return;
    const chart = chartRef.current;
    if (!chart) return;
    const refresh = () => {
      const next = chart.getBars();
      setChartBars((prev) =>
        prev.length === next.length && prev[prev.length - 1]?.time === next[next.length - 1]?.time ? prev : next,
      );
      const range = chart.getVisibleRange();
      const clamped = clampVisibleRange(next, range, MAX_VISIBLE_CANDLES);
      if (clamped && range && (clamped.from !== range.from || clamped.to !== range.to)) {
        chart.setVisibleRange(clamped);
      }
      setVisibleRange(clamped ?? range);
    };
    refresh();
    const offBars = chart.subscribeBars(refresh);
    const offViewport = chart.subscribeViewport((range) => {
      const bars = chart.getBars();
      const clamped = clampVisibleRange(bars, range, MAX_VISIBLE_CANDLES);
      if (clamped && (clamped.from !== range.from || clamped.to !== range.to)) {
        chart.setVisibleRange(clamped);
      }
      setVisibleRange(clamped ?? range);
    });
    return () => {
      offBars();
      offViewport();
    };
  }, [chartReady, chartRef]);

  useEffect(() => {
    const onStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string; sourceLabel?: string; updatedAt?: number }>).detail;
      if (!detail) return;
      const label = detail.sourceLabel || detail.source;
      if (label) setChartSource(label);
      if (typeof detail.updatedAt === "number" && Number.isFinite(detail.updatedAt)) {
        setChartAsOf(detail.updatedAt);
      }
    };
    window.addEventListener(KOVA_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(KOVA_STATUS_EVENT, onStatus);
  }, []);

  const zoomChart = (factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = chart.getBars();
    const current = chart.getVisibleRange();
    const next = zoomRange(bars, current, factor, MAX_VISIBLE_CANDLES);
    if (next && chart.setVisibleRange(next)) setVisibleRange(next);
  };

  const resetChartView = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = chart.getBars();
    const next = resetRange(bars, MAX_VISIBLE_CANDLES);
    if (next && chart.setVisibleRange(next)) setVisibleRange(next);
  };

  return { chartBars, visibleRange, chartSource, chartAsOf, zoomChart, resetChartView };
}

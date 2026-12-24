import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DataProvenance } from "@/components/common/DataProvenance";
import { formatCompact, formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import {
  MAX_VISIBLE_CANDLES,
  candleBody,
  candleDirection,
  candleDirectionLabel,
  keyboardZoomAction,
  moveSelection,
  normalizeBars,
  visibleBars,
  type ChartBar,
  type TimeRange,
} from "@/lib/chartAccessibility";

export type ChartAccessibilityLayerProps = {
  symbol: string;
  timeframe: string;
  bars: readonly ChartBar[];
  visibleRange: TimeRange | null;
  source?: string | null;
  asOf?: number | null;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  children: ReactNode;
};

const BUTTON_CLASS =
  "inline-flex h-11 min-w-11 items-center justify-center rounded-md border border-[#232329] bg-[#141418] px-2.5 text-[11px] font-medium text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/60 hover:text-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-8 sm:min-w-8";

function priceDigits(value: number): number {
  const abs = Math.abs(value);
  if (abs >= 100) return 2;
  if (abs >= 1) return 4;
  if (abs >= 0.01) return 6;
  return 8;
}

export function ChartAccessibilityLayer({
  symbol,
  timeframe,
  bars,
  visibleRange,
  source,
  asOf,
  onZoomIn,
  onZoomOut,
  onReset,
  children,
}: ChartAccessibilityLayerProps) {
  const sorted = useMemo(() => normalizeBars(bars), [bars]);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const previousLengthRef = useRef(0);

  useEffect(() => {
    setSelectedIndex(null);
    previousLengthRef.current = 0;
  }, [symbol, timeframe]);

  useEffect(() => {
    const length = sorted.length;
    const previousLength = previousLengthRef.current;
    previousLengthRef.current = length;
    if (length === 0) {
      setSelectedIndex(null);
      return;
    }
    setSelectedIndex((current) => {
      if (current == null) return length - 1;
      if (previousLength > 0 && current >= previousLength - 1) return length - 1;
      return Math.min(current, length - 1);
    });
  }, [sorted.length]);

  const selectedBar = selectedIndex != null ? sorted[selectedIndex] : sorted[sorted.length - 1];
  const direction = selectedBar ? candleDirection(selectedBar) : null;
  const body = direction ? candleBody(direction) : null;
  const change =
    selectedBar && selectedBar.open !== 0 ? (selectedBar.close - selectedBar.open) / selectedBar.open : null;
  const displayBars = useMemo(
    () => visibleBars(sorted, visibleRange, MAX_VISIBLE_CANDLES),
    [sorted, visibleRange],
  );
  const effectiveAsOf = asOf ?? (sorted.length ? sorted[sorted.length - 1].time : null);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const zoom = keyboardZoomAction(event.key);
    if (zoom) {
      event.preventDefault();
      if (zoom === "in") onZoomIn();
      else if (zoom === "out") onZoomOut();
      else onReset();
      return;
    }
    const next = moveSelection(selectedIndex ?? sorted.length - 1, sorted.length, event.key);
    if (next != null) {
      event.preventDefault();
      setSelectedIndex(next);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#232329] bg-[#0B0B0D] px-2 py-1.5">
        <div role="group" aria-label="Chart zoom" className="flex items-center gap-1">
          <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={onZoomIn} className={BUTTON_CLASS}>
            +
          </button>
          <button type="button" aria-label="Zoom out" title="Zoom out (-)" onClick={onZoomOut} className={BUTTON_CLASS}>
            −
          </button>
          <button type="button" aria-label="Reset chart view" title="Reset view (0)" onClick={onReset} className={BUTTON_CLASS}>
            Reset
          </button>
        </div>
        <button
          type="button"
          aria-expanded={tableOpen}
          aria-controls="chart-ohlc-table"
          onClick={() => setTableOpen((open) => !open)}
          className={BUTTON_CLASS}
        >
          {tableOpen ? "Hide data table" : "Data table"}
        </button>
        <DataProvenance className="ms-auto" source={source} asOf={effectiveAsOf} />
      </div>

      <div
        role="region"
        aria-label={`Price chart for ${symbol} ${timeframe}. Use Left and Right arrows to read candle values, plus and minus to zoom, and 0 to reset.`}
        tabIndex={0}
        data-testid="chart-focusable"
        onKeyDown={handleKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
        }}
        className="relative min-h-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#38BDF8]"
      >
        {children}
      </div>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="chart-candle-readout"
        className="flex min-h-[34px] flex-wrap items-center gap-x-3 gap-y-1 border-t border-[#232329] bg-[#0B0B0D] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[#8E8E95]"
      >
        {selectedBar && direction && body ? (
          <>
            <span className="text-[#F5F5F7]">{formatDateTime(selectedBar.time)}</span>
            <span>
              O <b className="font-medium text-[#F5F5F7]">{formatNumber(selectedBar.open, { digits: priceDigits(selectedBar.open) })}</b>
            </span>
            <span>
              H <b className="font-medium text-[#F5F5F7]">{formatNumber(selectedBar.high, { digits: priceDigits(selectedBar.high) })}</b>
            </span>
            <span>
              L <b className="font-medium text-[#F5F5F7]">{formatNumber(selectedBar.low, { digits: priceDigits(selectedBar.low) })}</b>
            </span>
            <span>
              C <b className="font-medium text-[#F5F5F7]">{formatNumber(selectedBar.close, { digits: priceDigits(selectedBar.close) })}</b>
            </span>
            <span>{change == null ? "—" : formatPercent(change, { digits: 2, signed: true })}</span>
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true">{body === "hollow" ? "○" : "●"}</span>
              <span className="text-[#F5F5F7]">{candleDirectionLabel(direction)}</span>
              <span>· {body}</span>
            </span>
            <span>
              Vol <b className="font-medium text-[#F5F5F7]">{formatCompact(selectedBar.volume)}</b>
            </span>
            {focused ? (
              <span className="ms-auto hidden text-[10px] text-[#5E5E66] sm:inline">
                ← → candles · + − zoom · 0 reset
              </span>
            ) : null}
          </>
        ) : (
          <span>No candle data yet.</span>
        )}
      </div>

      {tableOpen ? (
        <div id="chart-ohlc-table" className="max-h-[320px] overflow-auto border-t border-[#232329] bg-[#0B0B0D]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left font-mono text-[11px] tabular-nums text-[#F5F5F7]">
              <caption className="sr-only">
                OHLC candles for {symbol} {timeframe}. Source: {source ?? "unknown"}.
                {effectiveAsOf ? ` As of ${formatDateTime(effectiveAsOf)}.` : ""}
              </caption>
              <thead className="sticky top-0 z-10 bg-[#141418] text-[#8E8E95]">
                <tr>
                  <th scope="col" className="px-2.5 py-1.5 font-medium">Time</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">Open</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">High</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">Low</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">Close</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">Change</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium">Direction</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium">Body</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">Volume</th>
                </tr>
              </thead>
              <tbody>
                {displayBars.map((bar) => {
                  const rowDirection = candleDirection(bar);
                  const rowBody = candleBody(rowDirection);
                  const rowChange = bar.open !== 0 ? (bar.close - bar.open) / bar.open : null;
                  const isSelected = selectedBar?.time === bar.time;
                  return (
                    <tr
                      key={bar.time}
                      data-direction={rowDirection}
                      data-body={rowBody}
                      data-selected={isSelected ? "true" : undefined}
                      className={cn("border-t border-[#1A1A20]", isSelected && "bg-[#38BDF8]/10")}
                    >
                      <th scope="row" className="whitespace-nowrap px-2.5 py-1.5 font-normal text-[#8E8E95]">
                        {formatDateTime(bar.time)}
                      </th>
                      <td className="px-2.5 py-1.5 text-right">{formatNumber(bar.open, { digits: priceDigits(bar.open) })}</td>
                      <td className="px-2.5 py-1.5 text-right">{formatNumber(bar.high, { digits: priceDigits(bar.high) })}</td>
                      <td className="px-2.5 py-1.5 text-right">{formatNumber(bar.low, { digits: priceDigits(bar.low) })}</td>
                      <td className="px-2.5 py-1.5 text-right">{formatNumber(bar.close, { digits: priceDigits(bar.close) })}</td>
                      <td className="px-2.5 py-1.5 text-right">
                        {rowChange == null ? "—" : formatPercent(rowChange, { digits: 2, signed: true })}
                      </td>
                      <td className="px-2.5 py-1.5">{candleDirectionLabel(rowDirection)}</td>
                      <td className="px-2.5 py-1.5">
                        <span aria-hidden="true">{rowBody === "hollow" ? "○" : "●"}</span>{" "}
                        {rowBody === "hollow" ? "Hollow" : "Filled"}
                      </td>
                      <td className="px-2.5 py-1.5 text-right">{formatCompact(bar.volume)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}

import { useEffect, useRef } from "react";

/**
 * Free TradingView advanced chart, themed to the Kova AI palette:
 * pure-black pane, faint white grid, Netflix Red down candles and
 * green up candles.
 *
 * The widget is a vendor <script> that injects an iframe, so it is created
 * imperatively. React StrictMode mounts an effect twice in development: the
 * container is cleared before every append, so exactly one chart renders.
 */

const SCRIPT_SRC = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";

/** Candle colours. Up is the repo's gain green, down is Netflix Red. */
const UP = "#22C55E";
const DOWN = "#E50914";
const GRID = "rgba(255, 255, 255, 0.06)";

const OVERRIDES = {
  "paneProperties.background": "#000000",
  "paneProperties.backgroundType": "solid",
  "paneProperties.vertGridProperties.color": GRID,
  "paneProperties.horzGridProperties.color": GRID,
  "scalesProperties.textColor": "#8E8E95",
  "mainSeriesProperties.candleStyle.upColor": UP,
  "mainSeriesProperties.candleStyle.downColor": DOWN,
  "mainSeriesProperties.candleStyle.borderUpColor": UP,
  "mainSeriesProperties.candleStyle.borderDownColor": DOWN,
  "mainSeriesProperties.candleStyle.wickUpColor": UP,
  "mainSeriesProperties.candleStyle.wickDownColor": DOWN,
} as const;

type TradingViewChartProps = {
  /** TradingView symbol, e.g. `BINANCE:BTCUSDT`. */
  symbol?: string;
  /** Chart height in pixels. */
  height?: number;
  /** Bar interval: `"D"` for daily, `"60"` for hourly. */
  interval?: string;
  className?: string;
};

export function TradingViewChart({
  symbol = "BINANCE:BTCUSDT",
  height = 520,
  interval = "D",
  className,
}: TradingViewChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = "";
    const widget = document.createElement("div");
    widget.className = "tradingview-widget-container__widget";
    widget.style.height = "100%";
    widget.style.width = "100%";
    container.appendChild(widget);

    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.type = "text/javascript";
    script.async = true;
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol,
      interval,
      timezone: "Etc/UTC",
      theme: "dark",
      style: "1",
      locale: "en",
      backgroundColor: "#000000",
      gridColor: GRID,
      hide_side_toolbar: false,
      allow_symbol_change: true,
      withdateranges: true,
      details: false,
      studies: [],
      support_host: "https://www.tradingview.com",
      overrides: OVERRIDES,
    });
    container.appendChild(script);

    return () => {
      container.innerHTML = "";
    };
  }, [symbol, interval]);

  // The vendor script overwrites the container's inline height with 100%, so
  // the fixed height lives on an outer wrapper and the container fills it.
  return (
    <div
      className={`w-full overflow-hidden rounded-xl border border-border/60 bg-black ${className ?? ""}`}
      style={{ height }}
    >
      <div
        ref={containerRef}
        className="tradingview-widget-container h-full w-full"
        aria-label={`TradingView chart for ${symbol}`}
      />
    </div>
  );
}

export default TradingViewChart;

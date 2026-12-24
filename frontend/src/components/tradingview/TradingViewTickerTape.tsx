import { useEffect, useRef } from "react";

/**
 * Free TradingView ticker tape, themed for the Kova AI palette.
 *
 * The widget is a vendor <script> that injects an iframe, so it is created
 * imperatively. React StrictMode mounts an effect twice in development: the
 * container is cleared before every append, so exactly one tape renders.
 */

/** Default watchlist: crypto, US mega-caps, the S&P 500 ETF and EUR/USD. */
export const DEFAULT_TICKER_SYMBOLS = [
  "BINANCE:BTCUSDT",
  "BINANCE:ETHUSDT",
  "NASDAQ:NVDA",
  "NASDAQ:AAPL",
  "AMEX:SPY",
  "FX:EURUSD",
] as const;

const SCRIPT_SRC = "https://s3.tradingview.com/external-embedding/embed-widget-ticker-tape.js";

type TradingViewTickerTapeProps = {
  /** TradingView symbols, e.g. `NASDAQ:NVDA`. */
  symbols?: readonly string[];
  className?: string;
  onError?: () => void;
};

/** Turn `BINANCE:BTCUSDT` into the short label the tape shows. */
function titleFor(symbol: string): string {
  const [venue, ticker = symbol] = symbol.split(":");
  if (venue === "FX") return ticker.replace(/^([A-Z]{3})([A-Z]{3})$/, "$1/$2");
  if (ticker.endsWith("USDT")) return `${ticker.slice(0, -4)}/USDT`;
  return ticker;
}

export function TradingViewTickerTape({
  symbols = DEFAULT_TICKER_SYMBOLS,
  className,
  onError,
}: TradingViewTickerTapeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  // A string key keeps the effect stable when the caller passes a new array.
  const symbolsKey = symbols.join(",");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = "";
    const widget = document.createElement("div");
    widget.className = "tradingview-widget-container__widget";
    container.appendChild(widget);

    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.type = "text/javascript";
    script.async = true;
    script.onerror = () => onErrorRef.current?.();
    script.innerHTML = JSON.stringify({
      symbols: symbolsKey.split(",").map((symbol) => ({
        proName: symbol,
        // The vendor field is `description`; an unknown key makes the widget
        // fall back to its light, opaque defaults.
        description: titleFor(symbol),
      })),
      showSymbolLogo: true,
      isTransparent: true,
      displayMode: "adaptive",
      colorTheme: "dark",
      locale: "en",
    });
    container.appendChild(script);

    return () => {
      container.innerHTML = "";
    };
  }, [symbolsKey]);

  // The vendor tape ignores colorTheme/isTransparent and always paints a white
  // strip. Inverting the iframe (and rotating the hue back) turns that strip
  // black while keeping red/green quotes readable, so the tape sits on the
  // pure-black page. Remove the filter if the vendor starts honouring
  // colorTheme="dark".
  return (
    <div
      ref={containerRef}
      className={`tradingview-widget-container min-h-[46px] w-full overflow-hidden [&_iframe]:invert [&_iframe]:hue-rotate-180 ${className ?? ""}`}
      role="region"
      aria-label="Live market ticker tape"
    />
  );
}

export default TradingViewTickerTape;

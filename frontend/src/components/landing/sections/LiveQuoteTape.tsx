import { useState } from "react";
import { useReducedMotion } from "motion/react";
import type { LiveResource } from "@/hooks/useLiveResource";
import type { LandingQuote, LandingQuotesResponse } from "@/lib/landingApi";
import { TradingViewTickerTape } from "@/components/tradingview/TradingViewTickerTape";

const TICKER_SYMBOLS = ["AMEX:SPY", "NASDAQ:QQQ", "NASDAQ:NVDA", "BINANCE:BTCUSDT"] as const;

function formatPrice(value: number): string {
  const digits = value >= 10 ? 2 : 4;
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function StaticQuote({ quote }: { quote: LandingQuote }) {
  return (
    <li>
      <span className="tape-static-symbol">{quote.symbol}</span>
      <span className="tape-static-price">{formatPrice(quote.price)}</span>
      <span className={quote.pct >= 0 ? "is-up" : "is-down"}>{formatPct(quote.pct)}</span>
    </li>
  );
}

export function LiveQuoteTape({ quotes }: { quotes: LiveResource<LandingQuotesResponse> }) {
  const reduce = useReducedMotion();
  const [widgetFailed, setWidgetFailed] = useState(false);
  const list = quotes.data?.quotes ?? [];
  const showStatic = Boolean(reduce) || widgetFailed;

  return (
    <section className="landing-tape" id="tape" aria-labelledby="tape-title">
      <h2 id="tape-title" className="sr-only">
        Market tape
      </h2>
      <div className="landing-wrap tape-inner">
        {showStatic ? (
          quotes.status === "loading" && list.length === 0 ? (
            <span className="tape-state">Loading quotes…</span>
          ) : list.length === 0 ? (
            <>
              <span className="tape-state">Quotes unavailable.</span>
              <button type="button" className="landing-link-btn" onClick={quotes.retry}>
                Retry
              </button>
            </>
          ) : (
            <ul className="tape-static" aria-label="Market quotes">
              {list.map((quote) => (
                <StaticQuote key={quote.symbol} quote={quote} />
              ))}
            </ul>
          )
        ) : (
          <TradingViewTickerTape
            symbols={TICKER_SYMBOLS}
            className="tape-widget"
            onError={() => setWidgetFailed(true)}
          />
        )}
      </div>
    </section>
  );
}

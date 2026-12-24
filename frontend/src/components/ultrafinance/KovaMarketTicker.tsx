import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { Ticker } from './ticker'
import { UltraFinanceTheme } from './theme'
import type { Market, MarketCategory } from './types'
import { theme } from '@/lib/terminal-theme'
import { bareSymbol, loadQuotes, symbolMeta, type Quote } from '@/lib/velaKovaMarket'
import { symbolIconUrl } from '@/lib/velaKovaIcons'

/** Symbols shown on the landing strip: crypto, US mega-caps, the S&P 500 ETF, FX and gold. */
const TICKER_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'NVDA',
  'AAPL',
  'TSLA',
  'MSFT',
  'AMZN',
  'META',
  'GOOGL',
  'SPY',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'XAUUSD',
] as const

function priceDecimals(price: number): number {
  const p = Math.abs(price)
  if (!Number.isFinite(p) || p === 0) return 2
  if (p >= 1e4) return 1
  if (p >= 1e3) return 2
  if (p >= 100) return 3
  if (p >= 1) return 4
  return Math.min(8, 3 - Math.floor(Math.log10(p)))
}

function splitSymbol(bare: string, group: MarketCategory): { base: string; quote: string } {
  if (group === 'crypto' && bare.endsWith('USDT')) return { base: bare.slice(0, -4), quote: 'USDT' }
  if (group === 'forex' && /^[A-Z]{6}$/.test(bare)) return { base: bare.slice(0, 3), quote: bare.slice(3) }
  if (group === 'commodities' && bare.endsWith('USD')) return { base: bare.slice(0, -3), quote: 'USD' }
  return { base: bare, quote: 'USD' }
}

/** Turn a Kova quote into the Market shape the UltraFinance ticker reads. */
function quoteToMarket(symbol: string, quote: Quote): Market {
  const meta = symbolMeta(symbol)
  const bare = bareSymbol(meta.symbol) || meta.symbol
  const category: MarketCategory = quote.group
  const { base, quote: quoteCurrency } = splitSymbol(bare, category)
  return {
    symbol: bare,
    base,
    quote: quoteCurrency,
    name: meta.name,
    kind: 'spot',
    venue: 'lifi',
    category,
    price: quote.price,
    change24h: quote.pct / 100,
    volume24h: quote.volume,
    decimals: priceDecimals(quote.price),
    sizeDecimals: 2,
    logo: symbolIconUrl(symbol, quote.group),
    sparkline: quote.spark,
    starred: false,
  }
}

function isLiveQuote(quote: Quote | undefined): quote is Quote {
  return Boolean(quote && quote.live && quote.source !== 'simulated')
}

function buildMarkets(quotes: Record<string, Quote>): Market[] {
  return TICKER_SYMBOLS.flatMap((symbol) => {
    const quote = quotes[symbol]
    return isLiveQuote(quote) ? [quoteToMarket(symbol, quote)] : []
  })
}

/** Scrolling market band for the landing page, wired to Kova's shared quote loader. */
export function KovaMarketTicker({ className }: { className?: string }) {
  const navigate = useNavigate()
  const [markets, setMarkets] = useState<Market[]>([])
  const [loaded, setLoaded] = useState(false)
  const quotesRef = useRef<Record<string, Quote>>({})

  useEffect(() => {
    let cancelled = false
    const apply = (partial: Record<string, Quote>) => {
      if (cancelled) return
      let changed = false
      for (const [symbol, quote] of Object.entries(partial)) {
        if (isLiveQuote(quote)) {
          quotesRef.current[symbol] = quote
          changed = true
        }
      }
      if (!changed) return
      const next = buildMarkets(quotesRef.current)
      if (next.length) setMarkets(next)
    }
    const refresh = () => {
      void loadQuotes([...TICKER_SYMBOLS], { onUpdate: apply })
        .then((quotes) => {
          apply(quotes)
        })
        .catch(() => {
          /* keep the previous strip on a transient quote error */
        })
        .finally(() => {
          if (!cancelled) setLoaded(true)
        })
    }
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  if (!markets.length) {
    return (
      <UltraFinanceTheme theme={theme} className={className}>
        <div
          className="flex h-9 shrink-0 items-center border-b border-line-1 bg-page px-4 text-xs text-ink opacity-60"
          data-source="kova"
          role="status"
        >
          {loaded ? 'Markets unavailable' : 'Loading markets…'}
        </div>
      </UltraFinanceTheme>
    )
  }

  return (
    <UltraFinanceTheme theme={theme} className={className}>
      <Ticker
        markets={markets}
        onSelect={(market) => navigate(`/charts?symbol=${encodeURIComponent(market.symbol)}`)}
        className="bg-page"
        data-source="kova"
      />
    </UltraFinanceTheme>
  )
}

export default KovaMarketTicker

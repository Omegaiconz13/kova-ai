import type { TerminalSettings } from '@ultrafinance/terminal'

/** Venue is a venue UltraFinance routes to. */
export type Venue = 'hyperliquid' | 'lifi' | 'ondo' | 'polymarket'

/** Side is the direction of an order or trade. */
export type Side = 'buy' | 'sell'

/** OrderType is how an order is priced: a stop waits for its trigger price, then fills at market or at its price. */
export type OrderType = 'limit' | 'market' | 'stop'

/** TimeInForce is how long a limit order rests. */
export type TimeInForce = 'gtc' | 'ioc' | 'alo'

/** MarketKind is what a market trades. */
export type MarketKind = 'perp' | 'spot' | 'prediction'

/** Timeframe is the width of one candle, as the studio's Timeframe setting names it. */
export type Timeframe = NonNullable<TerminalSettings['timeframe']>

/** ChartStyle is how a price chart draws prices. */
export type ChartStyle = NonNullable<TerminalSettings['chartType']>

/** ProbabilityRange is how far back a probability chart looks. */
export type ProbabilityRange = NonNullable<TerminalSettings['predictRange']>

/** MarketCategory groups perps and spot markets for filtering. */
export type MarketCategory = 'crypto' | 'stocks' | 'indices' | 'commodities' | 'forex'

/** PredictionCategory groups prediction markets for filtering. */
export type PredictionCategory = 'music' | 'crypto' | 'sports' | 'culture' | 'weather' | 'box-office'

/** PositionSide is the direction of an open position. */
export type PositionSide = 'long' | 'short'

/** MarginMode is how margin is shared between positions. */
export type MarginMode = 'cross' | 'isolated'

/** YesNo is the side of a prediction outcome. */
export type YesNo = 'yes' | 'no'

/** VenueInfo describes a venue for display: its id, name, square logo and what it trades. */
export interface VenueInfo {
  id: Venue
  name: string
  logo: string
  kinds: MarketKind[]
}

/** Market is one perps or spot market as a list row shows it; prices are plain numbers and changes are fractions (0.0123 is 1.23%). */
export interface Market {
  symbol: string
  base: string
  quote: string
  name: string
  kind: Exclude<MarketKind, 'prediction'>
  venue: Venue
  category: MarketCategory
  price: number
  change24h: number
  volume24h: number
  openInterest?: number
  fundingRate?: number
  maxLeverage?: number
  decimals: number
  sizeDecimals: number
  logo?: string
  sparkline?: number[]
  starred?: boolean
}

/** Ticker is a market's latest prices and 24 hour stats for a header; fundingRate is the hourly rate as a fraction. */
export interface Ticker {
  symbol: string
  price: number
  mark?: number
  index?: number
  change24h: number
  high24h: number
  low24h: number
  volume24h: number
  openInterest?: number
  fundingRate?: number
  nextFundingAt?: number
}

/** Candle is one price bar; time is the bar's start in milliseconds since the epoch. */
export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

/** BookLevel is one price level of an order book. */
export interface BookLevel {
  price: number
  size: number
}

/** Book is a market's bids and asks, best first. */
export interface Book {
  bids: BookLevel[]
  asks: BookLevel[]
}

/** Trade is one public trade on a market; time is in milliseconds since the epoch. */
export interface Trade {
  id: string
  price: number
  size: number
  side: Side
  time: number
}

/** FundingPoint is one funding rate sample: the hourly rate as a fraction at a time in milliseconds. */
export interface FundingPoint {
  time: number
  rate: number
}

/** Position is an open perps position; size is in base units and pnl is in USD. */
export interface Position {
  id: string
  symbol: string
  base: string
  venue: Venue
  side: PositionSide
  size: number
  entryPrice: number
  markPrice: number
  liquidationPrice?: number
  leverage: number
  marginMode: MarginMode
  margin: number
  unrealizedPnl: number
  fundingPaid?: number
  takeProfit?: number
  stopLoss?: number
  decimals: number
  openedAt: number
}

/** Order is a working order; filled is in base units and time is when it was placed. */
export interface Order {
  id: string
  symbol: string
  base: string
  venue: Venue
  side: Side
  type: OrderType
  price?: number
  triggerPrice?: number
  size: number
  filled: number
  reduceOnly?: boolean
  tif?: TimeInForce
  decimals: number
  time: number
}

/** PastOrder is an order that is no longer working, with how it ended. */
export interface PastOrder extends Order {
  status: 'filled' | 'cancelled' | 'rejected' | 'expired'
  avgPrice?: number
}

/** Fill is one execution of an order. */
export interface Fill {
  id: string
  orderId?: string
  symbol: string
  base: string
  venue: Venue
  side: Side
  price: number
  size: number
  fee: number
  realizedPnl?: number
  liquidity?: 'maker' | 'taker'
  decimals: number
  time: number
}

/** FundingPayment is one funding charge or credit on a position; payment is in USD, positive when received. */
export interface FundingPayment {
  id: string
  symbol: string
  base: string
  venue: Venue
  side: PositionSide
  size: number
  rate: number
  payment: number
  time: number
}

/** Balance is one asset held, with its USD value. */
export interface Balance {
  asset: string
  total: number
  available: number
  usdValue: number
}

/** Account is an account's totals for a balance card. */
export interface Account {
  equity: number
  unrealizedPnl: number
  marginUsed: number
  withdrawable: number
  change24h?: number
  balances: Balance[]
}

/** Outcome is one outcome of a prediction market; chance and prices are between 0 and 1. */
export interface Outcome {
  id: string
  name: string
  subtitle?: string
  chance: number
  yesPrice: number
  noPrice: number
  change24h?: number
  volume?: number
  image?: string
}

/** PredictionMarket is one prediction market: a binary market has a single outcome named Yes or Up. */
export interface PredictionMarket {
  id: string
  question: string
  category: PredictionCategory
  venue: Venue
  binary: boolean
  upDown?: boolean
  outcomes: Outcome[]
  volume: number
  liquidity?: number
  traders?: number
  closesAt: number
  live?: boolean
  image?: string
  asset?: string
  rules: string
  source: string
  sourceUrl?: string
}

/** ProbabilitySeries is one outcome's chance over time, for a probability chart. */
export interface ProbabilitySeries {
  outcomeId: string
  name: string
  points: { time: number; chance: number }[]
}

/** PredictionPosition is a holding of shares in one side of one outcome. */
export interface PredictionPosition {
  id: string
  marketId: string
  question: string
  outcome: string
  side: YesNo
  shares: number
  avgPrice: number
  price: number
}

/** OrderDraft is what the order ticket submits; size is in base units. */
export interface OrderDraft {
  symbol: string
  side: Side
  type: OrderType
  size: number
  price?: number
  triggerPrice?: number
  leverage?: number
  marginMode?: MarginMode
  reduceOnly?: boolean
  tif?: TimeInForce
  takeProfit?: number
  stopLoss?: number
}

/** PredictionDraft is what the prediction ticket submits; amount is in USD for buys and shares for sells. */
export interface PredictionDraft {
  marketId: string
  outcomeId: string
  action: 'buy' | 'sell'
  side: YesNo
  type: 'market' | 'limit'
  amount: number
  limitPrice?: number
}

/** VenueQuote is one venue's price for an order, as the venue selector compares them. */
export interface VenueQuote {
  venue: Venue
  price: number
  fee: number
  priceImpact?: number
  available: boolean
  reason?: string
}

/** SearchResult is one hit of the site-wide search. */
export interface SearchResult {
  kind: 'market' | 'prediction' | 'position'
  id: string
  title: string
  subtitle?: string
  logo?: string
  value?: string
  change?: number
}

/** DemoProps is what every component's demo wrapper takes: the studio's settings and a class for its root. */
export interface DemoProps {
  settings?: TerminalSettings
  className?: string
}

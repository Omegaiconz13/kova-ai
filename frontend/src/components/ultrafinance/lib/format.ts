import type { MarketKind } from '../types'

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })

/** HOUR is one hour in milliseconds. */
export const HOUR = 3_600_000

/** DAY is one day in milliseconds. */
export const DAY = 24 * HOUR

/** MONTHS holds the short English month names, January first. */
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** stampFormat prints a date and a 24 hour time, such as Oct 2, 08:14. */
const stampFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** utcFormat prints a date and a 24 hour time in UTC, such as Dec 18, 06:00. */
const utcFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })

/** Turns a decimal string from the API into a finite number, or null when it is missing or not a number. */
export function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Counts the digits after the point in a step such as a tick size. */
export function decimalsOf(step: string | undefined): number {
  if (!step || !step.includes('.')) return 0
  return step.replace(/0+$/, '').split('.')[1]?.length ?? 0
}

/** Formats a decimal string for display with the given decimals, or by size when none are given; a dash when absent. */
export function formatNumber(value: string | number | null | undefined, places?: number): string {
  const n = toNumber(value)
  if (n === null) return value === null || value === undefined || value === '' ? '—' : String(value)
  const digits = places ?? (Math.abs(n) >= 1000 ? 2 : Math.abs(n) >= 1 ? 4 : 6)
  return n.toLocaleString('en-US', { minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits })
}

/** Formats a number with exactly the given decimals, such as 0.0500, so right-aligned columns line up. */
export function formatFixed(value: string | number | null | undefined, places: number): string {
  const n = toNumber(value)
  return n === null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
}

/** Formats a number compactly without a currency sign, such as 38.3K. */
export function formatCompact(value: string | number | null | undefined, places = 1): string {
  const n = toNumber(value)
  return n === null ? '—' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: places }).format(n)
}

/** Formats a dollar amount compactly, such as $1.2M. */
export function formatUsd(value: string | number | null | undefined): string {
  const n = toNumber(value)
  return n === null ? '—' : `$${compact.format(n)}`
}

/** Formats a fraction such as "0.0001" as a percentage. */
export function formatPercent(value: string | number | null | undefined, places = 2): string {
  const n = toNumber(value)
  return n === null ? '—' : `${(n * 100).toFixed(places)}%`
}

/** Formats a prediction price between 0 and 1 as the chance it implies, such as 62.5%. */
export function formatChance(value: string | number | null | undefined): string {
  const n = toNumber(value)
  return n === null ? '—' : `${(n * 100).toFixed(1)}%`
}

/** Formats a prediction price between 0 and 1 in cents, such as 62¢, with one decimal under 10¢ unless places is given. */
export function formatCents(value: string | number | null | undefined, places?: number): string {
  const n = toNumber(value)
  return n === null ? '—' : `${(n * 100).toFixed(places ?? (n * 100 < 10 ? 1 : 0))}¢`
}

/** Formats an ISO timestamp as a local time of day, with seconds unless asked not to. */
export function formatTime(value: string | undefined, seconds = true): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return seconds ? d.toLocaleTimeString('en-US', { hour12: false }) : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

/** Formats a time in milliseconds as a short local date and time, such as Oct 2, 08:14. */
export function formatStamp(time: number): string {
  return Number.isFinite(time) ? stampFormat.format(time) : '—'
}

/** Formats a time in milliseconds as a short date and time in UTC, such as Dec 18, 06:00 UTC. */
export function formatUtc(time: number): string {
  return Number.isFinite(time) ? `${utcFormat.format(time)} UTC` : '—'
}

/** Formats an ISO timestamp as a local time of day when it is from today, and with its date otherwise. */
export function formatWhen(value: string | undefined, now: Date = new Date(), seconds = true): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  if (d.toDateString() === now.toDateString()) return formatTime(value, seconds)
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit', hour12: false })
}

/** Checks that a typed amount is a plain positive decimal the API accepts. */
export function isDecimal(value: string): boolean {
  return /^\d{1,20}(\.\d{1,18})?$/.test(value) && Number(value) > 0
}

/** Splits a prediction symbol such as POLY-1:YES into its question and outcome. */
export function outcomeOf(symbol: string | undefined): { question: string; outcome: 'YES' | 'NO' | null } {
  const match = /^(.*):(YES|NO)$/.exec(symbol ?? '')
  return match ? { question: match[1] ?? '', outcome: match[2] as 'YES' | 'NO' } : { question: symbol ?? '', outcome: null }
}

/** Formats a price for a market's kind: a chance for prediction markets, a number otherwise. */
export function formatPrice(value: string | number | null | undefined, kind?: MarketKind, places?: number): string {
  return kind === 'prediction' ? formatChance(value) : formatNumber(value, places)
}

/** Formats a dollar amount in full with cents, such as $1,234.56, or -$12.40 when negative. */
export function formatMoney(value: string | number | null | undefined, places = 2): string {
  const n = toNumber(value)
  if (n === null) return '—'
  const text = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
  return `${n < 0 ? '-' : ''}$${text}`
}

/** Formats a dollar amount with a leading plus or minus, such as +$12.40, for profit and loss. */
export function formatSignedMoney(value: string | number | null | undefined, places = 2): string {
  const n = toNumber(value)
  if (n === null) return '—'
  return `${n > 0 ? '+' : ''}${formatMoney(n, places)}`
}

/** Formats a fraction with a leading plus or minus, such as +2.31%, for price changes. */
export function formatChange(value: string | number | null | undefined, places = 2): string {
  const n = toNumber(value)
  if (n === null) return '—'
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n * 100).toFixed(places)}%`
}

/** Says whether a number is up, down or flat, so callers can pick the up or down colour. */
export function trendOf(value: number | null | undefined): 'up' | 'down' | 'flat' {
  if (!value) return 'flat'
  return value > 0 ? 'up' : 'down'
}

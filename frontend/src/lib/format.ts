const DEFAULT_LOCALE = "en-US";

export type FormatNumberOptions = {
  digits?: number;
  signed?: boolean;
  locale?: string;
  fallback?: string;
};

export type PercentOptions = FormatNumberOptions & {
  /** Treat the input as a fraction (0.1234 -> 12.34%). Defaults to true. */
  fromFraction?: boolean;
};

export type BpsOptions = FormatNumberOptions & {
  /** Treat the input as a fraction (0.00125 -> 12.5 bps). Defaults to false. */
  fromFraction?: boolean;
};

export type CurrencyOptions = FormatNumberOptions & {
  currency?: string;
  compact?: boolean;
  currencyDisplay?: "symbol" | "narrowSymbol" | "code" | "name";
};

export type DateInput = string | number | Date | null | undefined;

export type DateFormatOptions = {
  locale?: string;
  timeZone?: string;
  dateStyle?: "full" | "long" | "medium" | "short";
  timeStyle?: "full" | "long" | "medium" | "short";
  fallback?: string;
};

export type AsOfOptions = {
  locale?: string;
  timeZone?: string;
  now?: Date;
  fallback?: string;
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function signPrefix(value: number, signed: boolean): string {
  if (value < 0) return "-";
  return signed && value > 0 ? "+" : "";
}

export function formatNumber(
  value: number | null | undefined,
  options: FormatNumberOptions = {},
): string {
  if (!isFiniteNumber(value)) return options.fallback ?? "—";
  const { digits = 2, signed = false, locale = DEFAULT_LOCALE } = options;
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(value));
  return `${signPrefix(value, signed)}${formatted}`;
}

export function formatPercent(
  value: number | null | undefined,
  options: PercentOptions = {},
): string {
  if (!isFiniteNumber(value)) return options.fallback ?? "—";
  const { fromFraction = true, digits = 2, signed = false, locale = DEFAULT_LOCALE } = options;
  const pct = fromFraction ? value * 100 : value;
  return `${formatNumber(pct, { digits, signed, locale })}%`;
}

export function formatBps(
  value: number | null | undefined,
  options: BpsOptions = {},
): string {
  if (!isFiniteNumber(value)) return options.fallback ?? "—";
  const { fromFraction = false, digits = 1, signed = false, locale = DEFAULT_LOCALE } = options;
  const bps = fromFraction ? value * 10_000 : value;
  return `${formatNumber(bps, { digits, signed, locale })} bps`;
}

export function formatCurrency(
  value: number | null | undefined,
  options: CurrencyOptions = {},
): string {
  if (!isFiniteNumber(value)) return options.fallback ?? "—";
  const {
    currency = "USD",
    digits = 2,
    signed = false,
    locale = DEFAULT_LOCALE,
    compact = false,
    currencyDisplay = "symbol",
  } = options;
  const formatted = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay,
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 0 : digits,
    maximumFractionDigits: compact ? 1 : digits,
  }).format(Math.abs(value));
  return `${signPrefix(value, signed)}${formatted}`;
}

export function formatCompact(
  value: number | null | undefined,
  options: FormatNumberOptions = {},
): string {
  if (!isFiniteNumber(value)) return options.fallback ?? "—";
  const { digits = 1, signed = false, locale = DEFAULT_LOCALE } = options;
  const formatted = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: digits,
  }).format(Math.abs(value));
  return `${signPrefix(value, signed)}${formatted}`;
}

export function formatDate(value: DateInput, options: DateFormatOptions = {}): string {
  const date = toDate(value);
  if (!date) return options.fallback ?? "—";
  const { locale = DEFAULT_LOCALE, timeZone, dateStyle = "medium" } = options;
  return new Intl.DateTimeFormat(locale, { dateStyle, timeZone }).format(date);
}

export function formatDateTime(value: DateInput, options: DateFormatOptions = {}): string {
  const date = toDate(value);
  if (!date) return options.fallback ?? "—";
  const {
    locale = DEFAULT_LOCALE,
    timeZone,
    dateStyle = "medium",
    timeStyle = "short",
  } = options;
  return new Intl.DateTimeFormat(locale, { dateStyle, timeStyle, timeZone }).format(date);
}

export function formatTime(value: DateInput, options: DateFormatOptions = {}): string {
  const date = toDate(value);
  if (!date) return options.fallback ?? "—";
  const { locale = DEFAULT_LOCALE, timeZone, timeStyle = "medium" } = options;
  return new Intl.DateTimeFormat(locale, { timeStyle, timeZone }).format(date);
}

function sameCalendarDay(a: Date, b: Date, locale: string, timeZone?: string): boolean {
  const formatter = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  });
  return formatter.format(a) === formatter.format(b);
}

/** Short provenance stamp: time only on the same day, date + time otherwise. */
export function formatAsOf(value: DateInput, options: AsOfOptions = {}): string {
  const date = toDate(value);
  if (!date) return options.fallback ?? "as of —";
  const { locale = DEFAULT_LOCALE, timeZone, now = new Date() } = options;
  if (sameCalendarDay(date, now, locale, timeZone)) {
    const time = new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone,
    }).format(date);
    return `as of ${time}`;
  }
  const day = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(date);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(date);
  return `as of ${day}, ${time}`;
}

import { baseVariables, inkOn, type Palette, type TerminalTheme, type ThemeInput } from '@ultrafinance/theme'

/** Tone keys from the UltraFinance studio theme map to the CSS variables the kit components read. */
const TONE_TO_VAR: Record<string, string> = {
  line1: '--line-1',
  line2: '--line-2',
  line3: '--line-3',
  line4: '--line-4',
  ink: '--ink',
  ink2: '--ink-2',
  ink3: '--ink-3',
  ink4: '--ink-4',
  accentInk: '--accent-ink',
  accentSoft: '--accent-soft',
  ctaInk: '--cta-ink',
  upStrong: '--up-strong',
  downStrong: '--down-strong',
  wickUp: '--candle-up-wick',
  wickDown: '--candle-down-wick',
  flashUp: '--flash-up',
  flashDown: '--flash-down',
  accent2: '--accent-2',
  onInv: '--on-inv',
  homeBg: '--home',
  goodBg: '--good-bg',
  goodLine: '--good-line',
  goodBtn: '--good-btn',
  blueLine: '--blue-line',
  series1: '--series-1',
  series2: '--series-2',
  series3: '--series-3',
  series4: '--series-4',
  series5: '--series-5',
  series6: '--series-6',
}

/** Input theme shape: a ThemeInput plus the studio's per-mode tones. */
export type ToneThemeInput = ThemeInput & {
  colors?: {
    dark?: Partial<Palette> & { tones?: Record<string, string> }
    light?: Partial<Palette> & { tones?: Record<string, string> }
  }
}

const DEFAULT_VARS: Record<string, string> = {
  '--font-num': '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  '--r-xs': '2px',
  '--r-sm': '2px',
  '--r-md': '4px',
  '--r': '4px',
  '--r-lg': '8px',
  '--r-pill': '999px',
  '--r-panel': '6px',
  '--r-button': '4px',
  '--r-input': '4px',
  '--r-popover': '6px',
  '--r-modal': '8px',
  '--row-h': '36px',
  '--row-h-sm': '30px',
  '--pad': '12px',
  '--gap': '8px',
  '--fs-2xs': '10px',
  '--fs-xs': '11px',
  '--fs-sm': '12px',
  '--fs': '13px',
  '--fs-md': '14px',
  '--fs-num': '13px',
  '--fs-lg': '16px',
  '--label-size': '10px',
  '--label-weight': '600',
  '--label-tracking': '0.06em',
  '--label-case': 'uppercase',
  '--dur-fast': '120ms',
  '--dur': '200ms',
  '--ease': 'cubic-bezier(0.2, 0, 0, 1)',
  '--spring': 'cubic-bezier(0.34, 1.4, 0.64, 1)',
  '--shadow': '0 8px 24px rgba(0, 0, 0, 0.32)',
  '--menu-shadow': '0 8px 24px rgba(0, 0, 0, 0.32)',
  '--dialog-shadow': '0 16px 48px rgba(0, 0, 0, 0.45)',
  '--drawer-shadow': '0 12px 32px rgba(0, 0, 0, 0.4)',
  '--sheet-shadow': '0 12px 32px rgba(0, 0, 0, 0.4)',
  '--thumb-shadow': '0 1px 2px rgba(0, 0, 0, 0.25)',
}

function toneVarName(key: string): string {
  if (TONE_TO_VAR[key]) return TONE_TO_VAR[key]
  return `--${key.replace(/[A-Z0-9]/g, (m) => `-${m.toLowerCase()}`)}`
}

/** Every CSS variable a theme sets in one colour mode: the full token set, palette, tones and motion values. */
export function themeVariables(theme: TerminalTheme, mode: 'dark' | 'light', tones?: Record<string, string>): Record<string, string> {
  const palette = theme.colors[mode]
  const toneVars: Record<string, string> = {}
  if (tones) {
    for (const [key, value] of Object.entries(tones)) {
      if (typeof value === 'string' && value) toneVars[toneVarName(key)] = value
    }
  }
  const upStrong = toneVars['--up-strong'] ?? palette.up
  const downStrong = toneVars['--down-strong'] ?? palette.down
  const long = toneVars['--long'] ?? palette.up
  const short = toneVars['--short'] ?? palette.down
  const vars: Record<string, string> = {
    ...DEFAULT_VARS,
    ...baseVariables(theme),
    ...toneVars,
    '--accent': palette.accent,
    '--accent-hi': palette.accent,
    '--accent-ink': toneVars['--accent-ink'] ?? inkOn(palette.accent),
    '--accent-soft': toneVars['--accent-soft'] ?? `${palette.accent}1f`,
    '--accent-tint': `${palette.accent}14`,
    '--up': palette.up,
    '--up-ink': inkOn(palette.up),
    '--up-soft': `${palette.up}24`,
    '--up-strong': upStrong,
    '--down': palette.down,
    '--down-ink': inkOn(palette.down),
    '--down-soft': `${palette.down}24`,
    '--down-strong': downStrong,
    '--cta': palette.cta,
    '--cta-ink': toneVars['--cta-ink'] ?? inkOn(palette.cta),
    '--page': palette.page,
    '--panel': palette.panel,
    '--canvas': toneVars['--canvas'] ?? palette.panel,
    '--edge': toneVars['--line-3'] ?? 'rgba(255, 255, 255, 0.12)',
    '--edge-2': toneVars['--line-4'] ?? 'rgba(255, 255, 255, 0.2)',
    '--long': long,
    '--long-ink': inkOn(long),
    '--short': short,
    '--short-ink': inkOn(short),
    '--good': toneVars['--good'] ?? '#22c55e',
    '--warn': toneVars['--warn'] ?? '#eab308',
    '--bad': toneVars['--bad'] ?? palette.down,
    '--candle-up': theme.candles === 'accent' ? palette.accent : upStrong,
    '--candle-up-ink': inkOn(theme.candles === 'accent' ? palette.accent : upStrong),
    '--candle-down': downStrong,
    '--candle-up-wick': toneVars['--candle-up-wick'] ?? (theme.candles === 'accent' ? palette.accent : upStrong),
    '--candle-down-wick': toneVars['--candle-down-wick'] ?? downStrong,
    '--vol-up': palette.up,
    '--vol-down': palette.down,
    '--r-md': `${theme.corner}px`,
    '--r': `${theme.corner}px`,
    '--r-lg': `${theme.corner + 4}px`,
  }
  for (const [key, value] of Object.entries(vars)) {
    if (!value) delete vars[key]
  }
  return vars
}

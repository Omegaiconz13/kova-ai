import { useEffect, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { fontHref, normalizeTheme, type TerminalTheme, type ThemeInput } from '@ultrafinance/theme'
import { themeVariables, type ToneThemeInput } from './lib/theme'

/** Props of UltraFinanceTheme. */
export interface UltraFinanceThemeProps {
  /** A theme from the UI Kit studio, or any part of one; missing fields take the defaults. */
  theme?: ToneThemeInput | ThemeInput | TerminalTheme
  /** Forces a colour mode instead of the theme's. */
  mode?: 'dark' | 'light'
  /** Load the theme's interface and numbers webfonts from Google Fonts. Default true. */
  loadFont?: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
}

/** Subscribes to changes of the light colour scheme preference. */
function onSchemeChange(callback: () => void): () => void {
  const query = matchMedia('(prefers-color-scheme: light)')
  query.addEventListener('change', callback)
  return () => query.removeEventListener('change', callback)
}

/** Follows the operating system's light or dark preference; dark when there is no browser. */
function useSystemMode(): 'dark' | 'light' {
  const light = useSyncExternalStore(
    typeof matchMedia === 'function' ? onSchemeChange : () => () => {},
    () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches,
    () => false,
  )
  return light ? 'light' : 'dark'
}

/** Adds the stylesheet link for a webfont once per page. */
function useFont(href: string | null) {
  useEffect(() => {
    if (!href || typeof document === 'undefined' || document.querySelector(`link[data-uf-font="${href}"]`)) return
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.dataset.ufFont = href
    document.head.append(link)
  }, [href])
}

/** Applies a UI Kit theme to every kit component inside it, without touching the rest of the page. */
export function UltraFinanceTheme({ theme, mode, loadFont = true, className, style, children }: UltraFinanceThemeProps) {
  const input = theme as ToneThemeInput | undefined
  const t = normalizeTheme(input as ThemeInput | undefined)
  const system = useSystemMode()
  const resolved: 'dark' | 'light' = mode ?? (t.mode === 'system' ? system : t.mode)
  const tones = input?.colors?.[resolved]?.tones
  useFont(loadFont ? fontHref(t.font) : null)
  const vars = themeVariables(t, resolved, tones) as CSSProperties
  return (
    <div className={className} data-uf-theme={resolved} data-uf-candles={t.candles} data-uf-stroke={t.stroke ? 'on' : 'off'} style={{ ...vars, ...style }}>
      {children}
    </div>
  )
}

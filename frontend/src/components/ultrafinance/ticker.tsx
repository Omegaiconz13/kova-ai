import { useEffect, useRef, type ComponentProps } from 'react'
import { cn } from './lib/cn'
import { formatChange } from './lib/format'
import type { Market } from './types'

/** Props of Ticker. */
export interface TickerProps extends Omit<ComponentProps<'div'>, 'onSelect'> {
  markets: readonly Market[]
  /** Called with the market a trader clicks. */
  onSelect?: (market: Market) => void
  /** Seconds one full pass of the list takes. */
  duration?: number
}

/** Ticker is the band of market movers: logo, symbol and the coloured 24h change, drifting left until hovered or focused. */
export function Ticker({ markets, onSelect, duration = 70, className, ...props }: TickerProps) {
  const track = useRef<HTMLDivElement>(null)
  const drift = useRef<Animation | null>(null)
  useEffect(() => {
    const el = track.current
    if (!el || typeof el.animate !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    drift.current = el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-50%)' }], { duration: duration * 1000, iterations: Infinity })
    return () => drift.current?.cancel()
  }, [duration])
  const pause = () => drift.current?.pause()
  const resume = () => drift.current?.play()
  return (
    <div data-slot="ticker" role="region" aria-label="Market Movers" onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={resume} className={cn('flex h-9 shrink-0 items-center overflow-x-hidden overflow-y-hidden border-b border-line-1 text-xs motion-reduce:overflow-x-auto [mask-image:linear-gradient(to_right,transparent,#000_24px,#000_calc(100%-24px),transparent)]', className)} {...props}>
      <div ref={track} className="flex w-max will-change-transform">
        {[0, 1].map((copy) => (
          <div key={copy} aria-hidden={copy === 1} className={cn('flex shrink-0 items-center gap-7 pr-7', copy === 1 && 'motion-reduce:hidden')}>
            {markets.map((m) => (
              <button key={m.symbol} type="button" tabIndex={copy === 1 ? -1 : 0} onClick={() => onSelect?.(m)} className="flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                {m.logo ? <img src={m.logo} alt="" className="size-3.5 rounded-sm bg-thumb" /> : <span className="size-3.5 rounded-sm bg-thumb" />}
                <b className="font-medium text-ink">{m.symbol}</b>
                <span className={cn('rounded-sm tabular-nums', m.change24h < 0 ? 'text-down' : 'text-up')}>{formatChange(m.change24h)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

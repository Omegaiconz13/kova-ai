import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  LineChart,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  StepBack,
  StepForward,
  Wallet,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatPrice } from "@/lib/velaKovaMarket";
import type { BacktestResult, ReplayAccountSnapshot, ReplayBar } from "@/lib/kovaReplayTrading";
import type { VelaReplayUiState } from "@/components/charts/VelaPineChart";
import "./replayControls.css";

export type ReplayOrderInput = {
  side: "buy" | "sell";
  type: "market" | "limit" | "stop";
  qty: number;
  price?: number;
  sl?: number;
  tp?: number;
};

export type ReplayControlsProps = {
  active: boolean;
  replay: VelaReplayUiState | null;
  replayStarting: boolean;
  replayError: string | null;
  replayAccount: ReplayAccountSnapshot | null;
  replayStatus: string | null;
  replayBars: ReplayBar[];
  backtest: BacktestResult | null;
  backtestBusy: boolean;
  onPlayPause: (speedMs: number) => void;
  onStep: () => void;
  onStepBack: () => Promise<void>;
  onStop: () => void;
  onRestart: () => Promise<void>;
  onSeek: (time: number) => Promise<boolean>;
  onResetAccount: () => void;
  onPlaceOrder: (order: ReplayOrderInput) => void;
  onClosePosition: () => void;
  onCancelOrder: (id: string) => void;
  onRunBacktest: () => Promise<void>;
  onChangeSpeed: (speedMs: number) => void;
};

function formatReplayTime(time: number | null | undefined): string {
  if (time == null || !Number.isFinite(time)) return "—";
  return new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function ReplayControls({
  active,
  replay,
  replayStarting,
  replayError,
  replayAccount,
  replayStatus,
  replayBars,
  backtest,
  backtestBusy,
  onPlayPause,
  onStep,
  onStepBack,
  onStop,
  onRestart,
  onSeek,
  onResetAccount,
  onPlaceOrder,
  onClosePosition,
  onCancelOrder,
  onRunBacktest,
  onChangeSpeed,
}: ReplayControlsProps) {
  const [paperOpen, setPaperOpen] = useState(false);
  const [scrubOpen, setScrubOpen] = useState(false);
  const [scrubIndex, setScrubIndex] = useState(0);
  const [qty, setQty] = useState("0.1");
  const [orderType, setOrderType] = useState<"market" | "limit" | "stop">("market");
  const [orderPrice, setOrderPrice] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [speed, setSpeed] = useState(800);

  useEffect(() => {
    if (active) {
      setPaperOpen(false);
      setScrubOpen(false);
    }
  }, [active]);

  const scrubMax = Math.max(0, replayBars.length - 1);
  const scrubBar = replayBars[Math.min(scrubIndex, scrubMax)] ?? null;
  const scrubRemaining = scrubBar ? replayBars.filter((bar) => bar.time > scrubBar.time).length : 0;

  const replayPlayPause = () => onPlayPause(speed);
  const replayStep = () => onStep();
  const replayStop = () => onStop();
  const replayRestart = () => onRestart();
  const replayReset = () => onResetAccount();
  const replayClose = () => onClosePosition();
  const cancelReplayOrder = (id: string) => onCancelOrder(id);
  const runReplayBacktest = () => onRunBacktest();
  const replayChangeSpeed = (ms: number) => {
    setSpeed(ms);
    onChangeSpeed(ms);
  };
  const replayTrade = (side: "buy" | "sell") =>
    onPlaceOrder({
      side,
      type: orderType,
      qty: Number(qty),
      price: orderType === "market" ? undefined : Number(orderPrice),
      sl: sl.trim() ? Number(sl) : undefined,
      tp: tp.trim() ? Number(tp) : undefined,
    });

  const openReplayScrubber = () => {
    if (!scrubOpen && replayBars.length) {
      const cursor = replay?.cursorTime ?? null;
      let index = replayBars.length - 1;
      if (cursor != null) {
        const found = replayBars.findIndex((bar) => bar.time >= cursor);
        if (found >= 0) index = found;
      }
      setScrubIndex(Math.max(0, Math.min(replayBars.length - 1, index)));
    }
    setScrubOpen((open) => !open);
  };

  const replayScrubJump = async () => {
    const bar = replayBars[Math.min(scrubIndex, scrubMax)];
    if (!bar) return;
    const moved = await onSeek(bar.time);
    if (moved) setScrubOpen(false);
  };

  return (
    <AnimatePresence>
{active && (
  <motion.div
    key="replay-bar"
    role="group"
    aria-label="Bar replay controls"
    initial={{ opacity: 0, y: 8 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: 8 }}
    transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
    className="pointer-events-auto absolute bottom-10 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-2"
  >
    {scrubOpen && replay?.active && (
      <motion.div
        key="replay-scrubber"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 6 }}
        transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
        className="w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#232329] bg-[#0B0B0D]/95 p-3 shadow-2xl backdrop-blur"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[#F5F5F7]">Replay start bar</span>
          <span className="font-mono text-[10.5px] tabular-nums text-[#8E8E95]">
            {scrubBar ? formatReplayTime(scrubBar.time) : "—"}
          </span>
        </div>
        <input
          type="range"
          aria-label="Replay start bar"
          min={0}
          max={scrubMax}
          value={Math.min(scrubIndex, scrubMax)}
          onChange={(event) => setScrubIndex(Number(event.target.value))}
          onPointerUp={() => void replayScrubJump()}
          className="kova-replay-range mt-2 w-full"
        />
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] tabular-nums text-[#8E8E95]">
            {scrubRemaining} bars left
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setScrubOpen(false)}
              className="rounded-md border border-[#232329] bg-[#141418] px-2 py-1 text-[10.5px] font-medium text-[#8E8E95] transition-colors hover:text-[#F5F5F7]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void replayScrubJump()}
              className="rounded-md bg-[#38BDF8] px-2 py-1 text-[10.5px] font-semibold text-black transition-colors hover:bg-[#7DD3FC]"
            >
              Jump here
            </button>
          </div>
        </div>
      </motion.div>
    )}

    <div className="kova-replay-strip flex items-center gap-1 rounded-full border border-[#232329] bg-[#0B0B0D]/95 px-2 py-1.5 shadow-2xl backdrop-blur">
      {replayStarting ? (
        <span className="flex items-center gap-2 px-2 text-[11px] text-[#8E8E95]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Rewinding history…
        </span>
      ) : replay?.active ? (
        <>
          <div className="flex items-center gap-2 ps-1.5 pe-1">
            <span className="kova-replay-live-dot" aria-hidden="true" />
            <span className="font-mono text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
              {formatReplayTime(replay.cursorTime)}
            </span>
            <span
              className="font-mono text-[10.5px] font-semibold tabular-nums text-[#38BDF8]"
              title="Bars left to reveal"
            >
              {replay.remaining} left
            </span>
          </div>
          <span className="kova-replay-divider" aria-hidden="true" />
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label="Step one bar back"
              title="Step back one bar"
              onClick={() => void onStepBack()}
              className="kova-replay-btn"
            >
              <StepBack className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={replay.playing ? "Pause replay" : "Play replay"}
              title={replay.playing ? "Pause" : "Play"}
              onClick={replayPlayPause}
              className="kova-replay-btn is-primary"
            >
              {replay.playing ? (
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              aria-label="Step one bar forward"
              title="Step forward one bar"
              onClick={replayStep}
              className="kova-replay-btn"
            >
              <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <span className="kova-replay-divider" aria-hidden="true" />
          <select
            aria-label="Replay speed"
            title="Playback speed"
            value={speed}
            onChange={(event) => replayChangeSpeed(Number(event.target.value))}
            className="kova-replay-select"
          >
            <option value={1600}>0.5×</option>
            <option value={800}>1×</option>
            <option value={400}>2×</option>
            <option value={200}>4×</option>
            <option value={100}>8×</option>
          </select>
          <button
            type="button"
            aria-label="Choose replay start bar"
            title="Choose start bar"
            aria-pressed={scrubOpen}
            onClick={openReplayScrubber}
            className={cn("kova-replay-btn", scrubOpen && "is-active")}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Exit replay"
            title="Exit replay"
            onClick={replayStop}
            className="kova-replay-btn"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </>
      ) : (
        <>
          <span className="ps-1.5 text-[11px] text-[#8E8E95]">{replayError ?? "Replay ended."}</span>
          <button
            type="button"
            aria-label="Restart replay"
            title="Restart replay"
            onClick={() => void replayRestart()}
            className="kova-replay-btn"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Exit replay"
            title="Exit replay"
            onClick={replayStop}
            className="kova-replay-btn"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  </motion.div>
)}

{active && replay?.active && (
  <motion.button
    key="replay-paper-toggle"
    type="button"
    aria-label="Replay paper account"
    aria-expanded={paperOpen}
    title={paperOpen ? "Hide paper account" : "Show paper account"}
    initial={{ opacity: 0, y: 4 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: 4 }}
    transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
    onClick={() => setPaperOpen((open) => !open)}
    className={cn(
      "pointer-events-auto absolute bottom-10 right-3 z-20 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10.5px] font-semibold shadow-lg backdrop-blur transition-colors",
      paperOpen
        ? "border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#38BDF8]"
        : "border-[#232329] bg-[#0B0B0D]/95 text-[#8E8E95] hover:border-[#3A3A44] hover:text-[#F5F5F7]",
    )}
  >
    <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
    Paper
    {replayAccount?.position && (
      <span
        className={cn(
          "font-mono tabular-nums",
          replayAccount.unrealizedPnl >= 0 ? "text-[#22C55E]" : "text-[#F87171]",
        )}
      >
        {replayAccount.unrealizedPnl >= 0 ? "+" : ""}
        {replayAccount.unrealizedPnl.toFixed(2)}
      </span>
    )}
  </motion.button>
)}

{active && replay?.active && paperOpen && (
  <motion.div
    key="replay-trading-card"
    role="region"
    aria-label="Replay paper trading"
    initial={{ opacity: 0, x: 8 }}
    animate={{ opacity: 1, x: 0 }}
    exit={{ opacity: 0, x: 8 }}
    transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
    className="pointer-events-auto absolute right-3 top-14 z-20 max-h-[calc(100%-9rem)] w-[310px] max-w-[calc(100%-1.5rem)] overflow-auto rounded-xl border border-[#232329] bg-[#0B0B0D]/95 p-3 shadow-2xl backdrop-blur"
  >
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F5F5F7]">
        <Wallet className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
        Paper account
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={replayReset}
          className="inline-flex items-center gap-1 rounded border border-[#232329] bg-[#141418] px-1.5 py-0.5 text-[10px] font-medium text-[#8E8E95] transition-colors hover:border-[#38BDF8]/60 hover:text-[#F5F5F7]"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Reset
        </button>
        <button
          type="button"
          aria-label="Close replay paper account"
          title="Close"
          onClick={() => setPaperOpen(false)}
          className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div className="mt-2 grid grid-cols-3 gap-1.5 text-[10px]">
      <div className="rounded border border-[#232329] bg-[#141418] px-2 py-1.5">
        <span className="block text-[#8E8E95]">Equity</span>
        <span className="block font-mono text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
          {replayAccount ? formatPrice(replayAccount.equity) : "—"}
        </span>
      </div>
      <div className="rounded border border-[#232329] bg-[#141418] px-2 py-1.5">
        <span className="block text-[#8E8E95]">P&amp;L</span>
        <span
          className={cn(
            "block font-mono text-[11px] font-semibold tabular-nums",
            (replayAccount?.realizedPnl ?? 0) >= 0 ? "text-[#22C55E]" : "text-[#F87171]",
          )}
        >
          {replayAccount ? `${replayAccount.realizedPnl >= 0 ? "+" : ""}${replayAccount.realizedPnl.toFixed(2)}` : "—"}
        </span>
      </div>
      <div className="rounded border border-[#232329] bg-[#141418] px-2 py-1.5">
        <span className="block text-[#8E8E95]">Win rate</span>
        <span className="block font-mono text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
          {replayAccount ? `${replayAccount.winRate.toFixed(0)}%` : "—"}
        </span>
      </div>
    </div>

    {replayAccount?.position && (
      <div className="mt-2 flex items-center justify-between gap-2 rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2 py-1.5 text-[10.5px]">
        <span className="text-[#F5F5F7]">
          <span className={cn("font-semibold", replayAccount.position.side === "long" ? "text-[#22C55E]" : "text-[#F87171]")}>
            {replayAccount.position.side === "long" ? "Long" : "Short"}
          </span>{" "}
          {replayAccount.position.qty} @ {formatPrice(replayAccount.position.entry)}
          <span className={cn("ms-1.5 font-mono tabular-nums", replayAccount.unrealizedPnl >= 0 ? "text-[#22C55E]" : "text-[#F87171]")}>
            {replayAccount.unrealizedPnl >= 0 ? "+" : ""}
            {replayAccount.unrealizedPnl.toFixed(2)}
          </span>
        </span>
        <button
          type="button"
          onClick={replayClose}
          className="rounded border border-[#232329] bg-[#141418] px-1.5 py-0.5 text-[10px] font-semibold text-[#F5F5F7] transition-colors hover:border-[#E50914]/60"
        >
          Close
        </button>
      </div>
    )}

    <div className="mt-2 grid grid-cols-2 gap-1.5">
      <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
        Order type
        <select
          aria-label="Replay order type"
          value={orderType}
          onChange={(event) => setOrderType(event.target.value as "market" | "limit" | "stop")}
          className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
        >
          <option value="market">Market</option>
          <option value="limit">Limit</option>
          <option value="stop">Stop</option>
        </select>
      </label>
      <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
        Quantity
        <input
          aria-label="Replay order quantity"
          type="number"
          min="0"
          step="any"
          value={qty}
          onChange={(event) => setQty(event.target.value)}
          className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
        />
      </label>
      {orderType !== "market" && (
        <label className="col-span-2 flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
          {orderType === "limit" ? "Limit price" : "Stop price"}
          <input
            aria-label="Replay order price"
            type="number"
            min="0"
            step="any"
            value={orderPrice}
            onChange={(event) => setOrderPrice(event.target.value)}
            placeholder={replayAccount?.lastPrice ? formatPrice(replayAccount.lastPrice) : "Price"}
            className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
          />
        </label>
      )}
      <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
        Stop loss
        <input
          aria-label="Replay stop loss"
          type="number"
          min="0"
          step="any"
          value={sl}
          onChange={(event) => setSl(event.target.value)}
          placeholder="Optional"
          className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
        />
      </label>
      <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
        Take profit
        <input
          aria-label="Replay take profit"
          type="number"
          min="0"
          step="any"
          value={tp}
          onChange={(event) => setTp(event.target.value)}
          placeholder="Optional"
          className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
        />
      </label>
    </div>

    <div className="mt-2 grid grid-cols-2 gap-1.5">
      <button
        type="button"
        onClick={() => replayTrade("buy")}
        className="rounded-md bg-[#22C55E] px-2 py-1.5 text-[11px] font-semibold text-black transition-colors hover:bg-[#3BD66F]"
      >
        Buy / Long
      </button>
      <button
        type="button"
        onClick={() => replayTrade("sell")}
        className="rounded-md bg-[#E50914] px-2 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#C90812]"
      >
        Sell / Short
      </button>
    </div>

    {replayAccount && replayAccount.pendingOrders.length > 0 && (
      <div className="mt-2 space-y-1">
        <p className="text-[10px] font-medium text-[#8E8E95]">Pending orders</p>
        {replayAccount.pendingOrders.map((order) => (
          <div key={order.id} className="flex items-center justify-between gap-1 rounded border border-[#232329] bg-[#141418] px-2 py-1 text-[10px]">
            <span className="text-[#F5F5F7]">
              {order.type} {order.side} {order.qty} @ {formatPrice(order.price)}
            </span>
            <button
              type="button"
              onClick={() => cancelReplayOrder(order.id)}
              className="text-[#8E8E95] hover:text-[#F87171]"
            >
              Cancel
            </button>
          </div>
        ))}
      </div>
    )}

    <div className="mt-3 border-t border-[#232329] pt-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#8E8E95]">
          <LineChart className="h-3 w-3" aria-hidden="true" />
          SMA crossover backtest
        </span>
        <button
          type="button"
          disabled={backtestBusy}
          onClick={() => void runReplayBacktest()}
          className="rounded border border-[#232329] bg-[#141418] px-2 py-0.5 text-[10px] font-semibold text-[#38BDF8] transition-colors hover:border-[#38BDF8]/60 disabled:opacity-50"
        >
          {backtestBusy ? "Running…" : "Run backtest"}
        </button>
      </div>
      {backtest && (
        <div className="mt-1.5 grid grid-cols-2 gap-1 text-[10px] text-[#8E8E95]">
          <span>Trades: <strong className="text-[#F5F5F7]">{backtest.stats.totalTrades}</strong></span>
          <span>Win rate: <strong className="text-[#F5F5F7]">{backtest.stats.winRate.toFixed(0)}%</strong></span>
          <span>
            Net P&amp;L:{" "}
            <strong className={backtest.stats.netPnl >= 0 ? "text-[#22C55E]" : "text-[#F87171]"}>
              {backtest.stats.netPnl >= 0 ? "+" : ""}
              {backtest.stats.netPnl.toFixed(2)}
            </strong>
          </span>
          <span>Max DD: <strong className="text-[#F5F5F7]">{backtest.stats.maxDrawdown.toFixed(1)}%</strong></span>
          <span>Return: <strong className="text-[#F5F5F7]">{backtest.stats.returnPct.toFixed(2)}%</strong></span>
          <span>
            PF:{" "}
            <strong className="text-[#F5F5F7]">
              {backtest.stats.profitFactor == null ? "∞" : backtest.stats.profitFactor.toFixed(2)}
            </strong>
          </span>
        </div>
      )}
    </div>

    {replayStatus && (
      <p role="status" className="mt-2 text-[10.5px] leading-relaxed text-[#38BDF8]">
        {replayStatus}
      </p>
    )}
  </motion.div>
)}

    </AnimatePresence>
  );
}

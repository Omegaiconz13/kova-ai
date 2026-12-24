/**
 * News rail panel: follows the active chart symbol and lists recent headlines
 * from the unified feed (Yahoo Finance for equities, ETFs, FX, futures and
 * commodities; Google News RSS with a Cointelegraph fallback for crypto).
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { fetchJsonWithTimeout } from "@/lib/fetchTimeout";
import { KOVA_MARKET_EVENT, bareSymbol, el } from "@/lib/velaKovaMarket";

type NewsItem = {
  title?: string | null;
  publisher?: string | null;
  link?: string | null;
  publishedAt?: number | null;
  summary?: string | null;
};

type NewsPayload = {
  ok?: boolean;
  symbol?: string;
  items?: NewsItem[];
  note?: string;
  source?: string;
  error?: string;
};

const SOURCE_LABELS: Record<string, string> = {
  yahoo: "Yahoo Finance",
  "google-news": "Google News",
  cointelegraph: "Cointelegraph",
};

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

function formatWhen(value: number | null | undefined): string {
  if (!value || !Number.isFinite(value)) return "";
  const ms = value > 1e12 ? value : value * 1000;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "";
  const delta = Date.now() - ms;
  if (delta >= 0 && delta < 60_000) return "just now";
  if (delta >= 0 && delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta >= 0 && delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  if (delta >= 0 && delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)}d ago`;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function mountNews(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-news");
  body.replaceChildren(root);

  let disposed = false;
  let loading = false;
  let queued = false;
  let lastSymbol = "";

  const toolbar = el("div", "kova-news-toolbar");
  const title = el("span", "kova-news-title", "News");
  const symbolLabel = el("span", "kova-news-symbol", "");
  const sourceEl = el("span", "kova-news-source", "");
  const refreshBtn = el("button", "kova-hdr-btn", "↻");
  refreshBtn.type = "button";
  refreshBtn.title = "Refresh news";
  refreshBtn.setAttribute("aria-label", "Refresh news");
  refreshBtn.addEventListener("click", () => void load(true));
  toolbar.append(title, symbolLabel, sourceEl, refreshBtn);

  const statusEl = el("p", "kova-panel-note kova-news-status", "Loading headlines…");
  const listWrap = el("div", "kova-news-list");
  root.append(toolbar, statusEl, listWrap);

  const render = (payload: NewsPayload) => {
    if (disposed) return;
    const source = payload.source ? SOURCE_LABELS[payload.source] ?? payload.source : "";
    sourceEl.textContent = source;
    sourceEl.hidden = !source;
    const items = (payload.items ?? []).filter((item) => item && (item.title || item.link));
    if (!items.length) {
      const note = payload.note || "No recent headlines for this symbol.";
      listWrap.replaceChildren(el("p", "kova-empty-state", note));
      return;
    }
    listWrap.replaceChildren(
      ...items.map((item) => {
        const row = el("article", "kova-news-item");
        const headline = el("a", "kova-news-headline", item.title || "Untitled");
        const link = typeof item.link === "string" ? item.link.trim() : "";
        if (/^https?:\/\//i.test(link)) {
          headline.href = link;
          headline.target = "_blank";
          headline.rel = "noopener noreferrer";
        }
        const meta = el(
          "div",
          "kova-news-meta",
          [item.publisher, formatWhen(item.publishedAt)].filter(Boolean).join(" · "),
        );
        if (typeof item.publishedAt === "number" && item.publishedAt > 0) {
          const ms = item.publishedAt > 1e12 ? item.publishedAt : item.publishedAt * 1000;
          meta.title = new Date(ms).toLocaleString();
        }
        row.append(headline, meta);
        if (item.summary) row.appendChild(el("p", "kova-news-summary", item.summary));
        return row;
      }),
    );
  };

  const load = async (force = false) => {
    if (disposed) return;
    if (loading) {
      queued = true;
      return;
    }
    const symbol = readActive(ctx);
    if (!symbol) {
      lastSymbol = "";
      statusEl.hidden = false;
      statusEl.textContent = "No active symbol.";
      listWrap.replaceChildren();
      return;
    }
    if (!force && symbol === lastSymbol) return;
    lastSymbol = symbol;
    loading = true;
    symbolLabel.textContent = symbol;
    statusEl.hidden = false;
    statusEl.textContent = "Loading headlines…";
    sourceEl.hidden = true;
    try {
      const payload = await fetchJsonWithTimeout<NewsPayload>(
        `/api/markets/feed/news?symbol=${encodeURIComponent(symbol)}&limit=20`,
        {},
        12_000,
      );
      if (disposed) return;
      if (payload.ok === false) throw new Error(payload.error || "News unavailable");
      statusEl.hidden = true;
      statusEl.textContent = "";
      render(payload);
    } catch (error) {
      if (disposed) return;
      statusEl.hidden = false;
      statusEl.textContent = error instanceof Error ? error.message : "News unavailable.";
      listWrap.replaceChildren(el("p", "kova-empty-state", "Headlines could not load."));
    } finally {
      loading = false;
      if (queued && !disposed) {
        queued = false;
        void load(true);
      }
    }
  };

  const onMarketChange = () => void load();
  window.addEventListener(KOVA_MARKET_EVENT, onMarketChange);
  void load(true);
  const retryTimer = window.setTimeout(() => void load(true), 1_500);
  const timer = window.setInterval(() => void load(true), 120_000);

  return {
    onOpen: () => void load(true),
    destroy: () => {
      disposed = true;
      window.removeEventListener(KOVA_MARKET_EVENT, onMarketChange);
      window.clearTimeout(retryTimer);
      window.clearInterval(timer);
    },
  };
}

/**
 * Registers Kova's contributed right-rail panels with Vela:
 *   Watchlist, Alerts, Order Panel, Order Book & Trades, Journal, Calendar
 *   and the Pine Script editor.
 * All of them live in the same dock, so only one drawer can be open at a time
 * and every drawer sits to the left of the far-right icon strip.
 */

import { registerSidePanel } from "@luxalgo/vela/plugin";
import { mountAlerts } from "@/lib/kovaRailAlerts";
import { mountCalendar } from "@/lib/kovaRailCalendar";
import { mountJournalDrawer } from "@/lib/kovaRailJournal";
import { mountOrderBook } from "@/lib/kovaRailOrderBook";
import { mountOrderPanel } from "@/lib/kovaRailOrder";
import { mountOrderFlow } from "@/lib/kovaRailOrderFlow";
import { mountScreener } from "@/lib/kovaRailScreener";
import { mountNews } from "@/lib/kovaRailNews";
import { mountPineEditor } from "@/components/markets/PineEditorPanel";
import { mountChartAiPanel } from "@/components/markets/ChartAiPanel";
import { mountTables } from "@/lib/kovaRailTables";
import { mountTradingPanel } from "@/lib/kovaRailTrading";
import { mountWatchlist } from "@/lib/kovaRailWatchlist";

let registered = false;

export function registerKovaPanels(): void {
  if (registered) return;
  registered = true;

  registerSidePanel({
    id: "kova.ai",
    title: "AI Copilot",
    icon: "kova-ai",
    order: 9,
    width: 370,
    resizable: true,
    minWidth: 320,
    maxWidth: 520,
    maximizable: true,
    mount: (_ctx, body, header) => mountChartAiPanel(body, header),
  });

  registerSidePanel({
    id: "kova.watchlist",
    title: "Watchlist",
    icon: "star",
    order: 10,
    width: 380,
    resizable: true,
    minWidth: 300,
    maxWidth: 460,
    maximizable: true,
    mount: (ctx, body, header) => mountWatchlist(ctx, body, header),
  });

  registerSidePanel({
    id: "kova.alerts",
    title: "Alerts",
    icon: "kova-alerts",
    order: 11,
    width: 310,
    resizable: true,
    minWidth: 270,
    maxWidth: 420,
    maximizable: true,
    mount: (ctx, body, header) => mountAlerts(ctx, body, header),
  });

  registerSidePanel({
    id: "kova.order",
    title: "Order Panel",
    icon: "kova-order",
    order: 12,
    width: 320,
    resizable: true,
    minWidth: 280,
    maxWidth: 420,
    maximizable: true,
    mount: (ctx, body) => mountOrderPanel(ctx, body),
  });

  registerSidePanel({
    id: "kova.orderbook",
    title: "Order Book & Trades",
    icon: "kova-orderbook",
    order: 13,
    width: 300,
    resizable: true,
    minWidth: 260,
    maxWidth: 400,
    maximizable: true,
    mount: (ctx, body) => mountOrderBook(ctx, body),
  });

  registerSidePanel({
    id: "kova.journal",
    title: "Journal",
    icon: "kova-journal",
    order: 14,
    width: 330,
    resizable: true,
    minWidth: 290,
    maxWidth: 460,
    maximizable: true,
    mount: (ctx, body) => mountJournalDrawer(ctx, body),
  });

  registerSidePanel({
    id: "kova.calendar",
    title: "Economic Calendar",
    icon: "kova-calendar",
    order: 15,
    width: 400,
    resizable: true,
    minWidth: 340,
    maxWidth: 520,
    maximizable: true,
    mount: (ctx, body) => mountCalendar(ctx, body),
  });

  // The Pine editor owns its header controls (script picker, Run, Copy, Save,
  // Reset, Maximize, Close), so the shell skips its default header row. It is
  // still a normal dock panel: same slot, same mutex, same left-edge resizer.
  registerSidePanel({
    id: "kova.pine",
    title: "Pine Script Editor",
    icon: "kova-pine",
    order: 16,
    width: 420,
    resizable: true,
    minWidth: 340,
    maxWidth: 640,
    maximizable: true,
    header: "none",
    mount: (_ctx, body, header) => mountPineEditor(body, header),
  });

  registerSidePanel({
    id: "kova.tables",
    title: "Tables",
    icon: "kova-table",
    order: 17,
    width: 340,
    resizable: true,
    minWidth: 280,
    maxWidth: 520,
    maximizable: true,
    mount: (ctx, body) => mountTables(ctx, body),
  });

  registerSidePanel({
    id: "kova.trading",
    title: "Trading panel",
    icon: "kova-trading",
    order: 18,
    width: 340,
    resizable: true,
    minWidth: 300,
    maxWidth: 460,
    maximizable: true,
    mount: (ctx, body) => mountTradingPanel(ctx, body),
  });

  registerSidePanel({
    id: "kova.screener",
    title: "Screener",
    icon: "kova-screener",
    order: 19,
    width: 380,
    resizable: true,
    minWidth: 320,
    maxWidth: 520,
    maximizable: true,
    mount: (ctx, body) => mountScreener(ctx, body),
  });

  registerSidePanel({
    id: "kova.news",
    title: "News",
    icon: "kova-news",
    order: 20,
    width: 360,
    resizable: true,
    minWidth: 300,
    maxWidth: 500,
    maximizable: true,
    mount: (ctx, body) => mountNews(ctx, body),
  });

  registerSidePanel({
    id: "kova.orderflow",
    title: "Order Flow",
    icon: "kova-flow",
    order: 21,
    width: 340,
    resizable: true,
    minWidth: 300,
    maxWidth: 480,
    maximizable: true,
    mount: (ctx, body) => mountOrderFlow(ctx, body),
  });
}

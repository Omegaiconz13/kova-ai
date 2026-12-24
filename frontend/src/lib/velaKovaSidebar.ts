/**
 * Kova entries for the Vela workspace's right-edge sidebar and topbar.
 *
 * Topbar:
 *   - `<< Replay`, Templates (bookmark), Indicators ▾ overrides, Undo/Redo;
 *   - right side: Monitor + Workspaces ▾, camera screenshot, fullscreen,
 *     and the red Trade ▾ button that toggles the Order Panel.
 * Sidebar:
 *   - top group: Watchlist, Alerts, Order Panel, Order Book & Trades, Journal,
 *     Economic Calendar, Pine editor (all registered in `velaKovaPanels.ts`);
 *   - bottom group: Objects, Data Window, Tables, Trading panel and Chart Settings.
 *
 * Registration is idempotent so a hot reload never doubles an entry.
 */

import { registerIcon, registerWidgetAction } from "@luxalgo/vela/plugin";
import { svg16 } from "@luxalgo/vela/ui";
import {
  bindSidebarRefresh,
  getActiveRightPanel,
  getMarketsPanel,
  openActiveRightPanel,
  setActiveRightPanel,
  setPendingAlertPrice,
  toggleMarketsPanel,
} from "@/lib/velaKova";
import { registerKovaPanels } from "@/lib/velaKovaPanels";

let registered = false;

export function registerKovaSidebar(): void {
  if (registered) return;
  registered = true;

  // Custom glyphs for entries the kit does not ship.
  registerIcon(
    "kova-ai",
    svg16('<path d="M8 2.2 9.4 6l3.8 1.4L9.4 8.8 8 12.6 6.6 8.8 2.8 7.4 6.6 6 8 2.2Z"/><path d="m12.8 10.6.55 1.4 1.45.55-1.45.55-.55 1.4-.55-1.4-1.45-.55 1.45-.55.55-1.4Z"/>'),
  );
  registerIcon("kova-pine", svg16('<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>'));
  registerIcon(
    "kova-watchlist",
    svg16(
      '<circle cx="3" cy="4.2" r="0.9" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none"/><circle cx="3" cy="11.8" r="0.9" fill="currentColor" stroke="none"/><path d="M5.6 4.2h8M5.6 8h8M5.6 11.8h8"/>',
    ),
  );
  registerIcon(
    "kova-replay",
    svg16('<path d="M2.4 3.8v8.4"/><path d="M8.8 4.2v7.6L4.2 8z"/><path d="M14 4.2v7.6L9.4 8z"/>'),
  );
  registerIcon(
    "kova-settings",
    svg16(
      '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1"/>',
    ),
  );
  registerIcon(
    "kova-journal",
    svg16(
      '<path d="M4 2.5h7.5v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"/><path d="M5.5 5h4M5.5 7.5h4M5.5 10h2.5"/>',
    ),
  );
  registerIcon(
    "kova-alerts",
    svg16('<path d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6c0 3.4-1.2 4.4-1.2 4.4h9.6s-1.2-1-1.2-4.4A3.6 3.6 0 0 0 8 2.2Z"/><path d="M6.6 12.6a1.5 1.5 0 0 0 2.8 0"/>'),
  );
  registerIcon(
    "kova-orderbook",
    svg16('<path d="M3 4h10M3 8h7M3 12h10"/><path d="M12.5 6.5 14.5 8l-2 1.5"/>'),
  );
  registerIcon(
    "kova-order",
    svg16(
      '<path d="M3.5 2.5h9v11l-2-1.2-2 1.2-2-1.2-2 1.2v-11Z"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3"/>',
    ),
  );
  registerIcon(
    "kova-calendar",
    svg16('<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3M5.5 9h1M9.5 9h1M5.5 11.2h1"/>'),
  );
  registerIcon(
    "kova-monitor",
    svg16('<rect x="2" y="3" width="12" height="8" rx="1.2"/><path d="M5.5 13.5h5M8 11v2.5"/>'),
  );
  registerIcon(
    "kova-table",
    svg16('<rect x="2" y="3" width="12" height="10" rx="1.2"/><path d="M2 6.5h12M6 6.5V13M10 6.5V13"/>'),
  );
  registerIcon(
    "kova-trading",
    svg16('<rect x="2" y="4.5" width="12" height="8.5" rx="1.4"/><path d="M5.5 4.5V3.2h5v1.3M2 8.2h12M8 8.2v1.4"/>'),
  );
  registerIcon(
    "kova-screener",
    svg16('<path d="M2.5 3.5h11l-4.2 5v4l-2.6 1.2V8.5l-4.2-5Z"/>'),
  );
  registerIcon(
    "kova-news",
    svg16('<rect x="2.2" y="3" width="11.6" height="10" rx="1.3"/><path d="M4.5 5.5h7M4.5 8h7M4.5 10.5h4"/>'),
  );
  registerIcon(
    "kova-flow",
    svg16('<path d="M2.5 5h5M8.5 5h5M2.5 11h3M6.5 11h7"/><path d="M7.5 3.2 9.5 5 7.5 6.8M5.5 9.2 3.5 11l2 1.8"/>'),
  );

  // ── Topbar actions ────────────────────────────────────────────────────────
  registerWidgetAction({
    id: "kova.ai",
    target: "topbar",
    label: "AI Copilot",
    icon: "kova-ai",
    iconOnly: true,
    mobile: "bar",
    order: 5,
    active: () => getActiveRightPanel() === "ai",
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      setActiveRightPanel("ai");
    },
  });

  registerWidgetAction({
    id: "kova.replay",
    target: "topbar",
    label: "Bar replay",
    icon: "kova-replay",
    iconOnly: true,
    order: 10,
    active: () => getMarketsPanel() === "replay",
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      toggleMarketsPanel("replay");
    },
  });

  registerWidgetAction({
    id: "kova.templates",
    target: "topbar",
    label: "Indicator Templates",
    icon: "bookmark",
    iconOnly: true,
    order: 20,
    active: () => getMarketsPanel() === "templates",
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      toggleMarketsPanel("templates");
    },
  });

  registerWidgetAction({
    id: "kova.workspaces",
    target: "topbar",
    label: "Workspaces ▾",
    icon: "kova-monitor",
    order: 30,
    active: () => getMarketsPanel() === "workspaces",
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      toggleMarketsPanel("workspaces");
    },
  });

  // Keep Vela's built-in Indicators button so the full indicator library stays
  // available. The star action beside it opens Kova's quick favorites menu.
  registerWidgetAction({
    id: "kova.favorites",
    target: "topbar",
    label: "Favorite indicators",
    icon: "star",
    iconOnly: true,
    order: 16,
    active: () => getMarketsPanel() === "indicators",
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      toggleMarketsPanel("indicators");
    },
  });

  // Red Trade button opens the same Order Panel as the rail receipt icon.
  registerWidgetAction({
    id: "kova.trade",
    target: "topbar",
    label: "Trade ▾",
    order: 10,
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      setActiveRightPanel("order");
    },
  });

  // ── Chart context-menu actions ────────────────────────────────────────────
  // Vela's hosted chart adds these price actions; the open-source build only
  // ships the reset/remove/settings rows, so contribute them here.
  registerWidgetAction({
    id: "kova.context.copy-price",
    target: "context:body",
    label: "Copy price",
    order: -29,
    when: (ctx) => ctx.pointer?.price != null,
    run: (ctx) => {
      const price = ctx.pointer?.price;
      if (price == null) return;
      const text = price.toLocaleString(undefined, { maximumFractionDigits: 8 });
      const clipboard = navigator.clipboard;
      if (clipboard?.writeText) {
        void clipboard.writeText(text).then(
          () => ctx.toast(`Copied ${text}`, "success"),
          () => ctx.toast("Could not copy the price.", "error"),
        );
      } else {
        ctx.toast(`Price ${text}`, "info");
      }
    },
  });

  registerWidgetAction({
    id: "kova.context.add-alert",
    target: "context:body",
    label: "Add alert at price",
    order: -28,
    when: (ctx) => ctx.pointer?.price != null,
    run: (ctx) => {
      const price = ctx.pointer?.price;
      if (price == null) return;
      setPendingAlertPrice(price);
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      openActiveRightPanel("alerts");
    },
  });

  registerWidgetAction({
    id: "kova.context.draw-hline",
    target: "context:body",
    label: "Draw horizontal line",
    order: -27,
    when: (ctx) => ctx.pointer?.price != null,
    run: (ctx) => {
      const pointer = ctx.pointer;
      if (!pointer || pointer.price == null) return;
      try {
        const drawings = ctx.chart.drawings;
        drawings.add("hline", {
          anchors: [{ time: pointer.time ?? Date.now(), price: pointer.price }],
          style: { lineColor: "#38BDF8", lineWidth: 1, lineStyle: "solid" },
        } as unknown as Parameters<typeof drawings.add>[1]);
      } catch {
        ctx.toast("Could not draw the horizontal line.", "error");
      }
    },
  });

  // ── Sidebar actions ───────────────────────────────────────────────────────
  registerKovaPanels();

  registerWidgetAction({
    id: "kova.settings",
    target: "sidebar",
    label: "Chart settings",
    icon: "kova-settings",
    order: 20,
    active: () => getActiveRightPanel() === "settings",
    run: (ctx) => {
      bindSidebarRefresh(() => ctx.sidebar.refresh());
      setActiveRightPanel("settings");
    },
  });
}

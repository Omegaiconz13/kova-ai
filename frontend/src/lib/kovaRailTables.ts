/**
 * Tables rail panel: matches Vela's hosted empty state for Pine Script tables.
 * The bundled Pine runtime does not dock rendered table objects into a panel,
 * so this panel holds the same placeholder and instructions until one arrives.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { el } from "@/lib/velaKovaMarket";

export function mountTables(_ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-tables");
  body.replaceChildren(root);

  const empty = el("div", "kova-empty-state kova-tables-empty");
  empty.append(
    el("span", "kova-empty-icon", "▦"),
    el("p", "kova-empty-title", "No tables here yet"),
    el(
      "p",
      "kova-empty-text",
      "Right-click a Pine Script® table on the chart and choose “Move to panel” to keep it here instead.",
    ),
  );
  root.appendChild(empty);

  return {};
}

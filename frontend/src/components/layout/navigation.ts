import {
  BookOpen,
  CalendarClock,
  CandlestickChart,
  FlaskConical,
  Layers,
  MessageSquare,
  Settings,
  Sliders,
  Wallet,
  Workflow,
} from "lucide-react";

export const NAVIGATION_GROUPS = [
  {
    id: "trade",
    items: [
      { id: "agent", to: "/app", icon: MessageSquare },
      { id: "markets", to: "/charts", icon: CandlestickChart },
      { id: "journal", to: "/journal", icon: BookOpen },
      { id: "strategies", to: "/strategies", icon: Layers },
      { id: "accounts", to: "/accounts", icon: Wallet },
    ],
  },
  {
    id: "research",
    items: [
      { id: "desk", to: "/desk", icon: Workflow },
      { id: "quantLab", to: "/quant-lab", icon: FlaskConical },
      { id: "optionsLab", to: "/options", icon: Sliders },
    ],
  },
  {
    id: "system",
    items: [
      { id: "scheduled", to: "/scheduled", icon: CalendarClock },
      { id: "settings", to: "/settings", icon: Settings },
    ],
  },
] as const;

export type NavigationItem = typeof NAVIGATION_GROUPS[number]["items"][number];

/** Legacy workspace routes that belong to a consolidated sidebar item. */
const NAVIGATION_ALIASES: Record<string, readonly string[]> = {
  "/accounts": ["/portfolio", "/paper-trading", "/runtime"],
  "/desk": ["/reports", "/projects", "/compare", "/runs"],
  "/quant-lab": ["/edge-lab", "/research-lab", "/alpha-zoo", "/correlation"],
};

export function isNavigationActive(to: string, pathname: string): boolean {
  if (to === "/app") {
    return pathname === "/app" || pathname === "/agent" || pathname.startsWith("/agent/");
  }
  if (pathname === to || pathname.startsWith(`${to}/`)) return true;
  return (NAVIGATION_ALIASES[to] ?? []).some(
    (alias) => pathname === alias || pathname.startsWith(`${alias}/`),
  );
}

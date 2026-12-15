import {
  Activity,
  BookOpen,
  Briefcase,
  CalendarClock,
  CandlestickChart,
  FileBarChart,
  FlaskConical,
  FolderKanban,
  Gauge,
  GitCompareArrows,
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
      { id: "paperTrading", to: "/paper-trading", icon: Wallet },
      { id: "portfolio", to: "/portfolio", icon: Briefcase },
      { id: "journal", to: "/journal", icon: BookOpen },
    ],
  },
  {
    id: "research",
    items: [
      { id: "desk", to: "/desk", icon: Workflow },
      { id: "reports", to: "/reports", icon: FileBarChart },
      { id: "projects", to: "/projects", icon: FolderKanban },
      { id: "edgeLab", to: "/edge-lab", icon: Gauge },
      { id: "researchLab", to: "/research-lab", icon: FlaskConical },
      { id: "alphaZoo", to: "/alpha-zoo", icon: Layers },
      { id: "optionsLab", to: "/options", icon: Sliders },
      { id: "correlation", to: "/correlation", icon: GitCompareArrows },
    ],
  },
  {
    id: "system",
    items: [
      { id: "scheduled", to: "/scheduled", icon: CalendarClock },
      { id: "runtime", to: "/runtime", icon: Activity },
      { id: "settings", to: "/settings", icon: Settings },
    ],
  },
] as const;

export type NavigationItem = typeof NAVIGATION_GROUPS[number]["items"][number];

export function isNavigationActive(to: string, pathname: string): boolean {
  if (to === "/app") {
    return pathname === "/app" || pathname === "/agent" || pathname.startsWith("/agent/");
  }
  return pathname === to || pathname.startsWith(`${to}/`);
}

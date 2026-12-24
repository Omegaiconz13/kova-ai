import { ChevronDown, CircleHelp } from "lucide-react";
import { Link, useInRouterContext, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { isNavigationActive, NAVIGATION_GROUPS, type NavigationItem } from "./navigation";

export function PageHelp({ className }: { className?: string } = {}) {
  const inRouter = useInRouterContext();
  if (!inRouter) return null;
  return <RoutedPageHelp className={className} />;
}

function RoutedPageHelp({ className }: { className?: string } = {}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const item = NAVIGATION_GROUPS.flatMap<NavigationItem>((group) => [...group.items]).find((entry) => isNavigationActive(entry.to, pathname));
  if (!item || item.id === "agent" || item.id === "markets") return null;
  return (
    <details key={item.id} className={cn("group border-b border-border/60 bg-card/40 px-4 py-1.5", className)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden">
        <CircleHelp className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        {t("navigation.howTo", { feature: t(`layout.${item.id}`) })}
        <ChevronDown className="ms-auto h-3 w-3 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="max-w-3xl space-y-1.5 py-2.5 text-[13px] leading-relaxed">
        <p>{t(`navigation.descriptions.${item.id}`)}</p>
        <p className="text-muted-foreground">{t(`navigation.instructions.${item.id}`)}</p>
        {item.to === "/desk" && <Link to="/app" className="inline-flex text-primary underline underline-offset-2">{t("navigation.startResearch")}</Link>}
      </div>
    </details>
  );
}

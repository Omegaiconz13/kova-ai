import { useEffect, useRef, useState } from "react";
import { Menu, X } from "lucide-react";
import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { isNavigationActive, NAVIGATION_GROUPS } from "./navigation";

export function SidebarNavigation({
  collapsed,
  onNavigate,
  allowFeatureMenu = true,
  drawer = false,
}: {
  collapsed: boolean;
  /** Called after a destination is chosen — the sidebar uses it to collapse to the rail. */
  onNavigate?: () => void;
  /** Compact mode on mobile needs the browse-features disclosure; the icon rail does not. */
  allowFeatureMenu?: boolean;
  /** Mobile drawer: always show labels, even below the md breakpoint. */
  drawer?: boolean;
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => { setMenuOpen(false); }, [pathname, collapsed]);
  useEffect(() => {
    if (!menuOpen) return;
    panelRef.current?.querySelector<HTMLElement>("a")?.focus();
    const close = () => setMenuOpen(false);
    const dismiss = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)
        && !triggerRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", dismiss);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", dismiss);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
    };
  }, [menuOpen]);

  const handleNavigate = () => {
    setMenuOpen(false);
    onNavigate?.();
  };

  // Desktop rows keep one fixed 260px geometry: the icon column sits in the
  // 60px rail, and labels begin exactly at 60px so the page clips them when
  // the rail is narrow. The sidebar width animation then reveals them smoothly
  // instead of mounting or reflowing content mid-transition.
  const groups = (compact: boolean, isDrawer = false) => NAVIGATION_GROUPS.map(({ id, items }, groupIndex) => (
    <section
      key={id}
      aria-label={t(`navigation.groups.${id}`)}
      className={cn(groupIndex > 0 && "mt-2 border-t border-border/60 pt-2")}
    >
      {!compact && (
        <p
          className={cn(
            "mb-1 whitespace-nowrap text-[11px] font-medium text-muted-foreground",
            isDrawer ? "px-2.5" : "ms-[52px]",
          )}
        >
          {t(`navigation.groups.${id}`)}
        </p>
      )}
      <div className="space-y-1">
        {items.map(({ id: itemId, to, icon: Icon }) => {
          const label = t(`layout.${itemId}`);
          const active = isNavigationActive(to, pathname);
          return (
            <Link
              key={to}
              to={to}
              aria-label={label}
              aria-current={active ? "page" : undefined}
              title={`${label} — ${t(`navigation.descriptions.${itemId}`)}`}
              onClick={handleNavigate}
              className={cn(
                "group relative flex items-center rounded-md text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                isDrawer ? "h-11 gap-2.5 px-2.5" : "h-9 w-full",
                active
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
              )}
            >
              {active ? (
                <>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute inset-y-0 start-0 rounded-md bg-primary/10",
                      isDrawer ? "w-full" : "w-11",
                    )}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-2 start-0 w-0.5 rounded-full bg-primary"
                  />
                </>
              ) : null}
              <span
                className={cn(
                  "relative z-10 flex shrink-0 items-center justify-center",
                  isDrawer ? "h-11 w-4" : "h-9 w-11",
                )}
              >
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0 transition-colors",
                    active ? "text-foreground" : "text-muted-foreground group-hover:text-foreground",
                  )}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </span>
              <span
                className={cn(
                  "relative z-10 truncate whitespace-nowrap",
                  isDrawer ? "min-w-0" : "ms-2 min-w-0",
                )}
              >
                {label}
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  ));

  return (
    <>
      <nav
        aria-label={t("layout.mainNavigation")}
        className="max-h-[60vh] w-full shrink-0 space-y-2 overflow-x-hidden overflow-y-auto p-2"
      >
        {allowFeatureMenu && (
          <button
            ref={triggerRef}
            type="button"
            aria-label={t("navigation.menu")}
            title={t("navigation.menu")}
            aria-expanded={menuOpen}
            aria-controls="sidebar-feature-menu"
            onClick={() => setMenuOpen((open) => !open)}
            className={cn(
              "flex h-11 w-full items-center justify-center rounded-md border border-border/70 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:h-9",
              !collapsed && "md:hidden",
            )}
          >
            <Menu className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        {groups(collapsed, drawer)}
      </nav>
      {menuOpen && (
        <nav
          ref={panelRef}
          id="sidebar-feature-menu"
          aria-label={t("navigation.menu")}
          className="fixed inset-y-0 start-12 z-40 w-[min(18rem,calc(100vw-3rem))] space-y-1 overflow-y-auto border-e border-border bg-card p-3 shadow-xl"
        >
          <div className="flex items-center justify-between px-2 py-1 text-[13px] font-medium">
            {t("navigation.menu")}
            <button
              type="button"
              aria-label={t("navigation.close")}
              onClick={() => { setMenuOpen(false); triggerRef.current?.focus(); }}
              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          {groups(false, true)}
        </nav>
      )}
    </>
  );
}

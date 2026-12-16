import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useSearchParams } from "react-router";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, Languages, Menu, Moon, Sun, Plus, Trash2, Pencil, MessageSquare, ChevronsLeft, ChevronsRight, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDarkMode } from "@/hooks/useDarkMode";
import { safeGet, safeSet } from "@/lib/storage";
import { useAgentStore } from "@/stores/agent";
import { useSessionsStore } from "@/stores/sessions";
import { BrandMark } from "@/components/common/BrandMark";
import { ConnectionBanner } from "@/components/layout/ConnectionBanner";
import { SUPPORTED_LANGUAGES } from "@/i18n";
import { toast } from "sonner";
import { SidebarNavigation } from "./SidebarNavigation";
import { isNavigationActive, NAVIGATION_GROUPS } from "./navigation";

type NavMode = "rail" | "pinned" | "hidden";

const SIDEBAR_WIDTH = { rail: 60, pinned: 260, hidden: 0 } as const;
const SIDEBAR_TRANSITION = { duration: 0.22, ease: [0.22, 1, 0.36, 1] as const };

function isMobileViewport(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 767px)").matches;
}

// APP_VERSION is sourced from i18n locale files (app.version key) to keep a
// single source of truth across the footer and every localised README.

export function Layout() {
  const { t } = useTranslation();

  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();
  const { dark, toggle } = useDarkMode();
  const sessions = useSessionsStore(s => s.sessions);
  const sessionsPhase = useSessionsStore(s => s.phase);
  const sessionsError = useSessionsStore(s => s.error);
  const refreshSessions = useSessionsStore(s => s.refresh);
  const sessionsLoading = sessionsPhase !== "settled";
  const pendingSessionActions = useRef(new Set<string>());
  const sseStatus = useAgentStore(s => s.sseStatus);
  const sseRetryAttempt = useAgentStore(s => s.sseRetryAttempt);
  // Sidebar state machine: icon rail (hover-reveal), pinned (locked open) or
  // hidden. The saved `qa-sidebar` value keeps older tabs in sync.
  const [navMode, setNavMode] = useState<NavMode>(() => {
    const saved = safeGet("qa-sidebar");
    if (saved === "expanded" || saved === "pinned") return "pinned";
    if (saved === "hidden") return "hidden";
    return "rail";
  });
  const [isHovered, setIsHovered] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(isMobileViewport);
  const isExpanded = navMode === "pinned" || (navMode === "rail" && isHovered);
  const sidebarWidth = navMode === "hidden"
    ? SIDEBAR_WIDTH.hidden
    : isExpanded
      ? SIDEBAR_WIDTH.pinned
      : SIDEBAR_WIDTH.rail;
  const reservedWidth = SIDEBAR_WIDTH[navMode];
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const sessionsPanelRef = useRef<HTMLDivElement>(null);
  const sessionsTriggerRef = useRef<HTMLButtonElement>(null);

  const activeSessionId = searchParams.get("session");
  const streamingSessionId = useAgentStore(s => s.streamingSessionId);

  useEffect(() => {
    if (!sessionsOpen) return;
    const dismiss = (event: MouseEvent) => {
      if (!sessionsPanelRef.current?.contains(event.target as Node)
        && !sessionsTriggerRef.current?.contains(event.target as Node)) setSessionsOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSessionsOpen(false);
        sessionsTriggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", dismiss);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", dismiss);
      document.removeEventListener("keydown", onKey);
    };
  }, [sessionsOpen]);

  useEffect(() => {
    safeSet(
      "qa-sidebar",
      navMode === "pinned" ? "expanded" : navMode === "hidden" ? "hidden" : "collapsed",
    );
  }, [navMode]);

  useEffect(() => {
    const syncSidebarPreference = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "qa-sidebar") return;
      const saved = safeGet("qa-sidebar");
      setIsHovered(false);
      setNavMode(
        saved === "expanded" || saved === "pinned" ? "pinned" : saved === "hidden" ? "hidden" : "rail",
      );
    };
    window.addEventListener("storage", syncSidebarPreference);
    return () => window.removeEventListener("storage", syncSidebarPreference);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 767px)");
    const syncViewport = () => {
      setIsMobile(media.matches);
      if (!media.matches) setMobileOpen(false);
    };
    syncViewport();
    media.addEventListener("change", syncViewport);
    return () => media.removeEventListener("change", syncViewport);
  }, []);

  // Selecting a destination collapses a hover-revealed rail, but never unpins
  // a sidebar the user pinned open.
  const handleNavigate = () => {
    setIsHovered(false);
    setSessionsOpen(false);
    setMobileOpen(false);
  };

  const cycleNavMode = () => {
    if (isMobile) {
      setMobileOpen((open) => !open);
      return;
    }
    setIsHovered(false);
    setSessionsOpen(false);
    setNavMode((prev) => prev === "rail" ? "pinned" : prev === "pinned" ? "hidden" : "rail");
  };

  const handleSidebarEnter = () => {
    if (navMode === "rail") setIsHovered(true);
  };

  const handleSidebarLeave = () => {
    setIsHovered(false);
  };

  const loadSessions = useCallback(() => { void refreshSessions(); }, [refreshSessions]);

  const isAgentPage = pathname === "/app" || pathname === "/agent" || pathname.startsWith("/agent/");
  const activeNavItem = NAVIGATION_GROUPS.flatMap((group) => [...group.items])
    .find((item) => isNavigationActive(item.to, pathname));
  const previousRoute = useRef<{ isAgentPage: boolean; sessionId: string | null } | null>(null);
  useEffect(() => {
    const previous = previousRoute.current;
    previousRoute.current = { isAgentPage, sessionId: activeSessionId };
    // The initial list also covers a direct link to a session. Later route
    // changes fetch only for a different page or an unlisted session.
    if (previous?.isAgentPage !== isAgentPage || (
      activeSessionId && previous?.sessionId !== activeSessionId
      && !useSessionsStore.getState().has(activeSessionId)
    )) {
      loadSessions();
    }
  }, [isAgentPage, activeSessionId, loadSessions]);

  useEffect(() => {
    window.addEventListener("focus", loadSessions);
    return () => window.removeEventListener("focus", loadSessions);
  }, [loadSessions]);

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const deleteSession = async (sid: string) => {
    if (pendingSessionActions.current.has(sid)) return;
    pendingSessionActions.current.add(sid);
    try {
      await useSessionsStore.getState().remove(sid);
      setDeleteTarget(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("settings.unknownError"));
    } finally {
      pendingSessionActions.current.delete(sid);
    }
  };

  const renameSession = async (sid: string) => {
    if (!renameValue.trim()) { setRenameTarget(null); return; }
    if (pendingSessionActions.current.has(sid)) return;
    pendingSessionActions.current.add(sid);
    const title = renameValue.trim();
    try {
      await useSessionsStore.getState().rename(sid, title);
      setRenameTarget(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("settings.unknownError"));
    } finally {
      pendingSessionActions.current.delete(sid);
    }
  };

  const sessionsBody = (
    <>
      <div className="flex items-center justify-between px-3 py-2">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
          {t('layout.sessions')}
        </span>
        <Link
          to="/agent"
          onClick={handleNavigate}
          aria-label={t('layout.newChat')}
          className="flex items-center gap-1 p-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          title={t('layout.newChat')}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
        {sessionsOpen && <button type="button" aria-label={t("layout.collapse")} onClick={() => { setSessionsOpen(false); sessionsTriggerRef.current?.focus(); }} className="rounded p-1.5 text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>}
      </div>

      {sessionsOpen && sessionsError && (
        <div className="mx-3 mb-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs">
          <p>{t("layout.sessionsLoadFailed")} {sessionsError}</p>
          <button type="button" onClick={loadSessions} disabled={sessionsLoading} className="mt-2 rounded border px-2 py-1 disabled:opacity-50">{t("connection.retry")}</button>
        </div>
      )}

      <div className="px-2 pb-2 space-y-0.5 overflow-auto flex-1">
        {sessionsPhase === "initial" ? (
          <div className="space-y-1.5 px-2 py-1">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-8 rounded-md bg-muted/50" />
            ))}
          </div>
        ) : !sessionsError && sessions.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground/60">{t('layout.noSessions')}</p>
        ) : null}
        {sessions.map((s) => {
          const isActive = s.session_id === activeSessionId;
          const isDeleting = deleteTarget === s.session_id;
          const isRenaming = renameTarget === s.session_id;
          return (
            <div key={s.session_id} className="group relative flex items-center">
              {isRenaming ? (
                <input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") renameSession(s.session_id); if (e.key === "Escape") setRenameTarget(null); }}
                  onBlur={() => renameSession(s.session_id)}
                  aria-label={`${t('layout.rename')}: ${s.title || s.session_id}`}
                  className="flex-1 min-w-0 ps-3 pe-2 py-1.5 rounded-md text-xs border border-primary bg-background outline-none focus:ring-2 focus:ring-primary/40"
                />
              ) : (
                <Link
                  to={`/agent?session=${s.session_id}`}
                  onClick={handleNavigate}
                  className={cn(
                    "flex-1 min-w-0 ps-2.5 pe-14 py-1.5 rounded-md text-xs transition-colors truncate block border-s-2",
                    isActive
                      ? "border-s-[#38BDF8] bg-[#38BDF8]/10 text-foreground font-medium"
                      : "border-s-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                  title={s.title || s.session_id}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {streamingSessionId === s.session_id ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />
                    ) : (
                      // Transparent placeholder keeps titles aligned with
                      // spinner rows without a meaningless gray dot.
                      <span className={cn(
                        "h-1.5 w-1.5 rounded-full shrink-0",
                        isActive ? "bg-primary/70" : "bg-transparent"
                      )} />
                    )}
                    <span className="min-w-0 truncate">{s.title || s.session_id.slice(0, 16)}</span>
                  </span>
                </Link>
              )}
              {!isRenaming && isDeleting ? (
                <div className="absolute end-0.5 flex items-center gap-0.5">
                  <button onClick={() => deleteSession(s.session_id)} className="p-1.5 text-danger hover:bg-danger/10 rounded text-[10px] font-medium">{t('layout.confirm')}</button>
                  <button onClick={() => setDeleteTarget(null)} className="p-1.5 text-muted-foreground hover:bg-muted rounded text-[10px]">{t('layout.cancel')}</button>
                </div>
              ) : !isRenaming ? (
                <div className="absolute end-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 flex items-center gap-0.5 transition-opacity">
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); setRenameTarget(s.session_id); setRenameValue(s.title || ""); }}
                    className="p-1.5 text-muted-foreground hover:text-foreground rounded"
                    title={t('layout.rename')}
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); setDeleteTarget(s.session_id); }}
                    className="p-1.5 text-muted-foreground hover:text-danger rounded"
                    title={t('layout.delete')}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );

  return (
    <div className="flex h-screen bg-background">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[70] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-primary/40"
      >
        {t('layout.skipToMain', { defaultValue: 'Skip to main content' })}
      </a>
      {/* Desktop spacer. The rail hover-reveals over the page instead of
          resizing it, so charts and tables do not reflow during the motion. */}
      <motion.div
        aria-hidden="true"
        initial={false}
        animate={{ width: reservedWidth }}
        transition={SIDEBAR_TRANSITION}
        className="hidden shrink-0 md:block"
      />
      {/* Sidebar: 60px icon rail, hover-reveals to 260px, pinned keeps full width. */}
      <motion.aside
        aria-label={t('layout.sidebar', { defaultValue: 'Kova AI sidebar' })}
        aria-hidden={navMode === "hidden" || undefined}
        inert={navMode === "hidden" ? true : undefined}
        data-nav-mode={navMode}
        data-expanded={isExpanded ? "true" : "false"}
        onMouseEnter={handleSidebarEnter}
        onMouseLeave={handleSidebarLeave}
        initial={false}
        animate={{ width: sidebarWidth }}
        transition={SIDEBAR_TRANSITION}
        className={cn(
          "fixed inset-y-0 start-0 z-40 hidden h-screen shrink-0 flex-col overflow-hidden border-e border-border bg-card md:flex",
          navMode === "hidden" && "pointer-events-none border-e-0",
          navMode === "rail" && isExpanded && "shadow-xl shadow-black/50",
          isExpanded ? "w-64" : "w-12",
          "max-md:w-12",
        )}
      >
        {/* Fixed-width inner pane: all labels stay mounted and are revealed by
            the clipping edge as the aside widens. */}
        <div className="flex h-full w-[260px] shrink-0 flex-col bg-card">
          {/* Brand: aligned to the same 48px row as the page header. */}
          <div className="flex h-12 shrink-0 items-center border-b border-border/60">
            <Link
              to="/app"
              aria-label="Kova AI"
              title="Kova AI"
              className="flex h-full w-full items-center"
            >
              <span className="flex w-[60px] shrink-0 justify-center">
                <BrandMark className="h-5 w-5 shrink-0" />
              </span>
              <span className="ms-2 whitespace-nowrap text-sm font-semibold tracking-[-0.01em]">
                Kova AI
              </span>
            </Link>
          </div>

          {/* Nav */}
          <SidebarNavigation collapsed={false} onNavigate={handleNavigate} allowFeatureMenu={false} />

          <button
            ref={sessionsTriggerRef}
            type="button"
            aria-label={t("layout.sessions")}
            aria-expanded={sessionsOpen}
            aria-controls="sidebar-sessions"
            title={t("layout.sessions")}
            onClick={() => setSessionsOpen((open) => !open)}
            className={cn("ms-2 mt-1.5 flex h-9 w-11 shrink-0 items-center justify-center rounded-md border-t border-border/60 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground", isExpanded && "hidden")}
          >
            <MessageSquare className="h-4 w-4" strokeWidth={1.75} />
          </button>

          {/* Rail keeps history in a disclosure; expanded shows it inline. The
              inline panel stays mounted so it fades with the width motion. */}
          {!sessionsOpen && (
            <div
              id="sidebar-sessions"
              aria-label={t("layout.sessions")}
              aria-hidden={!isExpanded || undefined}
              inert={!isExpanded ? true : undefined}
              className={cn(
                "mt-2 flex min-h-0 w-full flex-1 flex-col overflow-auto border-t border-border/60 transition-opacity duration-150",
                isExpanded ? "opacity-100" : "pointer-events-none opacity-0",
              )}
            >
              {sessionsBody}
            </div>
          )}

          {/* Footer */}
          <div className="mt-auto shrink-0 border-t border-border/60 py-1.5">
            <button
              onClick={toggle}
              title={dark ? t('layout.light') : t('layout.dark')}
              className="mx-2 flex h-8 w-[244px] items-center rounded-md text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span className="flex w-11 shrink-0 justify-center">
                {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </span>
              <span className="ms-2 whitespace-nowrap">{dark ? t('layout.light') : t('layout.dark')}</span>
            </button>
            <button
              onClick={() => { setIsHovered(false); setNavMode(isExpanded ? "rail" : "pinned"); }}
              title={isExpanded ? t('layout.collapse') : t('layout.expand')}
              className="mx-2 flex h-8 w-[244px] items-center rounded-md text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span className="flex w-11 shrink-0 justify-center">
                {isExpanded ? (
                  <ChevronsLeft className="h-3.5 w-3.5 rtl:rotate-180" />
                ) : (
                  <ChevronsRight className="h-3.5 w-3.5 rtl:rotate-180" />
                )}
              </span>
              <span className="ms-2 whitespace-nowrap">
                {isExpanded ? t('layout.collapse') : t('layout.expand')}
              </span>
            </button>
            <LanguageSwitcher rail />
            <div className="mx-2 flex h-5 w-[244px] items-center gap-1.5 whitespace-nowrap ps-[52px] text-[11px] text-muted-foreground">
              <span>{t('app.version')}</span>
              <span aria-hidden="true">·</span>
              <Link to="/about" onClick={handleNavigate} className="transition-colors hover:text-foreground">
                {t('layout.about')}
              </Link>
            </div>
          </div>
        </div>
      </motion.aside>

      {/* Sessions disclosure drawer (opened from the rail). */}
      <AnimatePresence>
        {sessionsOpen && (
          <motion.div
            ref={sessionsPanelRef}
            id="sidebar-sessions"
            aria-label={t("layout.sessions")}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            transition={{ duration: 0.16, ease: SIDEBAR_TRANSITION.ease }}
            className="fixed inset-y-0 start-[60px] z-40 flex w-[min(18rem,calc(100vw-3.75rem))] flex-col overflow-auto border-e border-border bg-card shadow-xl"
          >
            {sessionsBody}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main */}
      <div className="relative flex-1 flex flex-col overflow-hidden">
        {/* Sticky header with the Menu toggle: rail -> pinned -> hidden -> rail. */}
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-3">
          <button
            type="button"
            aria-label="Menu"
            title={
              isMobile
                ? mobileOpen ? "Close navigation" : "Open navigation"
                : navMode === "rail"
                  ? "Pin navigation"
                  : navMode === "pinned"
                    ? "Hide navigation"
                    : "Show navigation"
            }
            onClick={cycleNavMode}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <Menu className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
          {activeNavItem ? (
            <span className="truncate text-[13px] font-medium text-foreground">
              {t(`layout.${activeNavItem.id}`)}
            </span>
          ) : null}
        </header>
        {sessionsError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs">
            <span className="font-medium">{t("layout.sessionsLoadFailed")}</span>
            <span className="text-muted-foreground">{sessionsError}</span>
            <button type="button" onClick={loadSessions} disabled={sessionsLoading} className="ms-auto rounded-md border px-2 py-1 disabled:opacity-50">
              {sessionsLoading ? t("settings.loading") : t("connection.retry")}
            </button>
            <Link to="/settings" className="text-primary underline">{t("layout.settings")}</Link>
          </div>
        ) : <ConnectionBanner status={sseStatus} retryAttempt={sseRetryAttempt} />}
        <main id="main" className="flex flex-1 min-h-0 flex-col overflow-auto">
          <Outlet />
        </main>
      </div>

      {/* Mobile drawer: full navigation on small screens, closed by X, backdrop or a link. */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 md:hidden">
            <motion.div
              aria-hidden="true"
              className="absolute inset-0 bg-black/70"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setMobileOpen(false)}
            />
            <motion.aside
              aria-label="Mobile navigation"
              data-mobile-sidebar
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="absolute inset-y-0 start-0 flex w-[260px] max-w-[85vw] flex-col overflow-hidden border-e border-border/60 bg-card shadow-xl"
            >
              <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/60 px-3">
                <Link
                  to="/app"
                  aria-label="Kova AI"
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2"
                >
                  <BrandMark className="h-6 w-6 shrink-0" />
                  <span className="text-sm font-semibold tracking-[-0.01em]">Kova AI</span>
                </Link>
                <button
                  type="button"
                  aria-label="Close navigation"
                  onClick={() => setMobileOpen(false)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                <SidebarNavigation collapsed={false} allowFeatureMenu={false} drawer onNavigate={() => setMobileOpen(false)} />
              </div>
              <div className="shrink-0 border-t border-border/60 p-2">
                <div className="flex items-center justify-between">
                  <button
                    onClick={toggle}
                    className="flex items-center gap-1.5 rounded p-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    <span>{dark ? t('layout.light') : t('layout.dark')}</span>
                  </button>
                  <LanguageSwitcher />
                </div>
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Language switcher — dropdown listing every language registered in
// src/i18n/index.ts. Persists the choice via i18next's localStorage detector
// and emits the `languageChanged` event handled in the i18n module to flip
// <html dir/lang> for RTL languages.
//
// Positioning: the menu uses `position: fixed` and is placed at
// `(triggerLeft, triggerTop - gap)`. This bypasses every ancestor's
// `overflow: hidden/auto/scroll`, stacking contexts, and CSS direction
// rules, so the dropdown is *always* fully visible regardless of where the
// trigger sits in the layout or which language is active. We measure the
// trigger with getBoundingClientRect() and update on resize/scroll.
// ---------------------------------------------------------------------------
function LanguageSwitcher({ compact = false, rail = false }: { compact?: boolean; rail?: boolean }) {
  const { i18n, t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [menuStyle, setMenuStyle] = useState<{ left: number; bottom: number; minWidth: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent | TouchEvent) => {
      if (
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node) &&
        !(e.target as HTMLElement).closest?.("[data-lang-menu]")
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("touchstart", onClick, { passive: true });
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("touchstart", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Recompute the menu's fixed coordinates whenever it opens, or whenever
  // the viewport changes (resize / scroll / language switch). The menu is
  // anchored to the trigger's *left edge* and sits *above* the trigger.
  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const place = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (!r) return;
      // Anchor: align the menu's right edge with the trigger's right edge,
      // then clamp to the viewport so the menu never overflows the screen.
      const menuWidth = 160; // px — approx longest label "العربية" + padding
      const gap = 4; // mb-1
      const desiredLeft = r.right - menuWidth;
      const maxLeft = window.innerWidth - menuWidth - 8;
      const minLeft = 8;
      const left = Math.max(minLeft, Math.min(maxLeft, desiredLeft));
      setMenuStyle({
        left,
        // distance from viewport bottom: viewport height − trigger top + gap
        bottom: window.innerHeight - r.top + gap,
        minWidth: menuWidth,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  // i18n.language (singular) is the primary active language. We try an exact
  // match first against SUPPORTED_LANGUAGES. If that fails (e.g. a regional
  // variant like "ja-JP"), we fall back to i18n.languages (plural) which
  // includes both the detected and resolved codes. NOTE: i18n.languages
  // always contains the fallback language ("en"), so it must NOT be the
  // primary match — otherwise "en" being first in SUPPORTED_LANGUAGES
  // would always win and the switcher would never show any other language.
  const current =
    SUPPORTED_LANGUAGES.find((l) => l.code === i18n.language) ??
    SUPPORTED_LANGUAGES.find((l) => i18n.languages?.includes(l.code)) ??
    SUPPORTED_LANGUAGES[0];

  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={t("layout.language")}
        className={cn(
          "flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors",
          rail ? "mx-2 h-8 w-[244px] rounded-md hover:bg-muted" : "p-1.5 max-md:justify-center",
        )}
      >
        {rail ? (
          <span className="flex w-11 shrink-0 justify-center">
            <Languages className="h-3.5 w-3.5 shrink-0" />
          </span>
        ) : (
          <Languages className="h-3.5 w-3.5 shrink-0" />
        )}
        {!compact && (
          <span className={cn("whitespace-nowrap", rail ? "ms-2" : "max-md:hidden")}>{current.label}</span>
        )}
        {!compact && (
          <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", !rail && "max-md:hidden", open && "rotate-180")} />
        )}
      </button>
      {open && menuStyle && (
        <ul
          data-lang-menu
          aria-label="Select language"
          style={{
            position: "fixed",
            left: menuStyle.left,
            bottom: menuStyle.bottom,
            minWidth: menuStyle.minWidth,
            zIndex: 60,
          }}
          className="rounded-md border border-border/60 bg-popover shadow-lg ring-1 ring-black/5"
        >
          {SUPPORTED_LANGUAGES.map((lang) => {
            const active = lang.code === current.code;
            return (
              <li key={lang.code}>
                <button
                  type="button"
                  onClick={() => {
                    i18n.changeLanguage(lang.code).catch(console.error);
                    setOpen(false);
                  }}
                  aria-current={active || undefined}
                  className={cn(
                    "w-full flex items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-muted hover:text-foreground transition-colors",
                    active && "text-foreground",
                  )}
                >
                  <span className="flex-1 text-start whitespace-nowrap">{lang.label}</span>
                  {active && <Check className="h-3 w-3 shrink-0" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

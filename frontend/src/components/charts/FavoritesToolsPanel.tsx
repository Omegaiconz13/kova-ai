import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { motion } from "motion/react";
import { GripVertical, X } from "lucide-react";
import type { LuxIndicatorCatalogEntry } from "@/lib/kovaLuxIndicators";

export type FavoriteIndicator = {
  id: string;
  name: string;
  type: string;
  inputs?: Record<string, string | number | boolean>;
};

export type LuxPickerGroup = {
  family: string;
  items: LuxIndicatorCatalogEntry[];
};

export type FavoritesToolsPanelProps = {
  open: boolean;
  groups: LuxPickerGroup[];
  favorites: FavoriteIndicator[];
  status: string | null;
  onAdd: (item: FavoriteIndicator) => void;
  onClose: () => void;
  onManageTemplates: () => void;
};

const FAVORITES_POS_KEY = "kova_favorites_panel_pos";

function loadFavoritesPos(): { x: number; y: number } {
  try {
    const raw = window.localStorage.getItem(FAVORITES_POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      if (typeof parsed?.x === "number" && typeof parsed?.y === "number") {
        return { x: Math.max(0, parsed.x), y: Math.max(0, parsed.y) };
      }
    }
  } catch {
    /* storage blocked */
  }
  return { x: 16, y: 56 };
}

export function FavoritesToolsPanel({
  open,
  groups,
  favorites,
  status,
  onAdd,
  onClose,
  onManageTemplates,
}: FavoritesToolsPanelProps) {
  const [favoritesPos, setFavoritesPos] = useState<{ x: number; y: number }>(loadFavoritesPos);

  const [luxQuery, setLuxQuery] = useState("");
  const luxSearch = luxQuery.trim().toLowerCase();
  const luxGroups = groups
    .map((group) => ({
      family: group.family,
      items: luxSearch
        ? group.items.filter((item) => `${item.name} ${item.family}`.toLowerCase().includes(luxSearch))
        : group.items,
    }))
    .filter((group) => group.items.length > 0);
  const totalCount = groups.reduce((sum, group) => sum + group.items.length, 0);

  const startFavoritesDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    const shell = handle.closest(".kova-chart-shell") as HTMLElement | null;
    const bounds = shell?.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = favoritesPos.x;
    const originY = favoritesPos.y;
    let next = favoritesPos;
    handle.setPointerCapture?.(event.pointerId);
    const onMove = (moveEvent: PointerEvent) => {
      const maxX = bounds ? Math.max(0, bounds.width - 280) : 1200;
      const maxY = bounds ? Math.max(0, bounds.height - 120) : 720;
      next = {
        x: Math.max(0, Math.min(maxX, originX + moveEvent.clientX - startX)),
        y: Math.max(0, Math.min(maxY, originY + moveEvent.clientY - startY)),
      };
      setFavoritesPos(next);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      try {
        window.localStorage.setItem(FAVORITES_POS_KEY, JSON.stringify(next));
      } catch {
        /* storage blocked */
      }
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };


  return (
    <>
{open && (
  <motion.div
    key="indicators-menu"
    data-kova-menu
    role="dialog"
    aria-label="Favorite tools"
    initial={{ opacity: 0, scale: 0.98 }}
    animate={{ opacity: 1, scale: 1 }}
    exit={{ opacity: 0, scale: 0.98 }}
    transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
    style={{ left: favoritesPos.x, top: favoritesPos.y }}
    className="pointer-events-auto absolute z-40 w-[300px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-xl border border-[#232329] bg-[#0B0B0D]/95 shadow-2xl backdrop-blur"
  >
    <div
      onPointerDown={startFavoritesDrag}
      className="flex cursor-grab touch-none select-none items-center justify-between gap-2 border-b border-[#232329] px-2.5 py-2 active:cursor-grabbing"
    >
      <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F5F5F7]">
        <GripVertical className="h-3.5 w-3.5 text-[#5E5E66]" aria-hidden="true" />
        Favorite tools
        <span className="text-[9.5px] font-medium text-[#5E5E66]">drag to move</span>
      </span>
      <button
        type="button"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={onClose}
        aria-label="Close favorite tools"
        className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
    <div className="space-y-3 p-3">
      <div>
        <p className="text-[11px] font-medium text-[#8E8E95]">
          Quick favorites
        </p>
        <div className="mt-1.5 grid max-h-44 grid-cols-2 gap-1.5 overflow-auto pe-0.5">
          {favorites.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onAdd(item)}
              className="rounded-md border border-[#232329] bg-[#141418] px-2 py-1.5 text-start text-[11px] font-medium text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/60 hover:bg-[#38BDF8]/10"
            >
              + {item.name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-medium text-[#8E8E95]">LuxAlgo Library</p>
          <span className="text-[10px] text-[#5E5E66]">
            {totalCount} indicators
          </span>
        </div>
        <input
          type="search"
          value={luxQuery}
          onChange={(event) => setLuxQuery(event.target.value)}
          placeholder="Search LuxAlgo indicators…"
          aria-label="Search LuxAlgo indicators"
          className="mt-1.5 w-full rounded-md border border-[#232329] bg-[#141418] px-2 py-1.5 text-[11px] text-[#F5F5F7] placeholder:text-[#5E5E66] focus:border-[#38BDF8] focus-visible:outline-none"
        />
        <div className="mt-1.5 max-h-56 space-y-2 overflow-auto pe-0.5">
          {luxGroups.map((group) => (
            <div key={group.family}>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#5E5E66]">
                {group.family}
              </p>
              <div className="grid grid-cols-2 gap-1">
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    title={item.name}
                    onClick={() =>
                      onAdd({ id: item.id, name: item.name, type: item.type })
                    }
                    className="truncate rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-start text-[10.5px] font-medium text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/60 hover:bg-[#38BDF8]/10"
                  >
                    + {item.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {luxGroups.length === 0 && (
            <p className="rounded border border-dashed border-[#232329] p-2 text-[10.5px] text-[#8E8E95]">
              No LuxAlgo indicators match “{luxQuery}”.
            </p>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          setIndicatorStatus(null);
          setMarketsPanel("templates");
        }}
        className="w-full rounded-md border border-[#232329] bg-[#141418] px-2 py-1.5 text-start text-[11px] font-semibold text-[#38BDF8] transition-colors hover:border-[#38BDF8]/60"
      >
        Manage indicator templates →
      </button>
      {status && (
        <p role="status" className="text-[11px] leading-relaxed text-[#38BDF8]">
          {status}
        </p>
      )}
    </div>
  </motion.div>
  )}

    </>
  );
}

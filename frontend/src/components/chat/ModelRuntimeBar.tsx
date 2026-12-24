import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Cpu, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LLMSettings, SessionModelSelection } from "@/lib/api";
import { effortLabelKey } from "@/lib/reasoningEffort";

interface Props {
  settings: LLMSettings | null;
  runtimeProvider?: string;
  runtimeModel?: string;
  runtimeReasoningEffort?: string;
  sessionModel?: SessionModelSelection | null;
  onSelectionChange?: (selection: { provider: string; model: string; reasoning_effort: string }) => void;
  onClearSelection?: () => void;
  /**
   * "bar" renders the full-width strip that used to sit under the workspace
   * header. "composer" renders compact pills that sit inside the chat input
   * box, next to the attach button and left of the send button.
   */
  variant?: "bar" | "composer";
}

interface PopoverProps {
  settings: LLMSettings;
  providerId: string;
  providerLabel: string;
  model: string;
  reasoningEffort: string;
  sessionModel?: SessionModelSelection | null;
  onSelectionChange?: (selection: { provider: string; model: string; reasoning_effort: string }) => void;
  onClearSelection?: () => void;
  placement: "down" | "up";
}

function SelectionPopover({
  settings,
  providerId,
  providerLabel,
  model,
  reasoningEffort,
  sessionModel,
  onSelectionChange,
  onClearSelection,
  placement,
}: PopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const provider = settings.providers.find((item) => item.name === providerId);
  const position = placement === "up" ? "bottom-full mb-2" : "top-8";
  /* In the composer the trigger sits near the left edge of the input, so the
     panel opens upward and grows to the end of the row; on the header bar it
     stays anchored to the end. The width is capped to the viewport so it never
     runs off a phone screen. */
  const anchor = placement === "up" ? "start-0" : "end-0";

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        title={t("agent.changeModel")}
        aria-label={`${t("agent.changeModel")}: ${providerLabel}`}
      >
        <Settings2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="hidden sm:inline">{t("agent.changeModel")}</span>
      </button>
      <AnimatePresence>
        {open && (
      <motion.div
        role="dialog"
        aria-label={t("agent.changeModel")}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 4 }}
        transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
        className={`absolute ${anchor} ${position} z-30 w-[min(16rem,calc(100vw-5rem))] space-y-3 rounded-lg border border-border bg-popover p-3 text-start shadow-lg`}
      >
        <label className="block text-[11px] text-muted-foreground">
          {t("agent.provider")}
          <select
            className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-info"
            value={providerId}
            onChange={(event) => {
              const nextProvider = settings.providers.find((item) => item.name === event.target.value);
              const nextModel = nextProvider?.model_options?.[0] || nextProvider?.default_model || settings.model_name;
              onSelectionChange?.({ provider: event.target.value, model: nextModel, reasoning_effort: "" });
            }}
          >
            {settings.providers.map((item) => <option key={item.name} value={item.name}>{item.label}</option>)}
          </select>
        </label>
        <label className="block text-[11px] text-muted-foreground">
          {t("agent.model")}
          <select
            className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-info"
            value={model}
            onChange={(event) => onSelectionChange?.({ provider: providerId, model: event.target.value, reasoning_effort: reasoningEffort || "" })}
          >
            {Array.from(new Set([...(provider?.model_options || []), provider?.default_model || model])).filter(Boolean).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label className="block text-[11px] text-muted-foreground">
          {t("agent.reasoningStrength")}
          <select
            className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-info"
            value={reasoningEffort || ""}
            onChange={(event) => onSelectionChange?.({ provider: providerId, model, reasoning_effort: event.target.value })}
          >
            <option value="">{t("settings.providerDefault")}</option>
            {(provider?.reasoning_efforts || []).map((effort) => <option key={effort} value={effort}>{effort}</option>)}
          </select>
        </label>
        {sessionModel?.source === "session" && onClearSelection && (
          <button type="button" className="h-8 w-full rounded-md border border-border px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" onClick={onClearSelection}>
            {t("agent.useInheritedModel")}
          </button>
        )}
      </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function ModelRuntimeBar({
  settings,
  runtimeProvider,
  runtimeModel,
  runtimeReasoningEffort,
  sessionModel,
  onSelectionChange,
  onClearSelection,
  variant = "bar",
}: Props) {
  const { t } = useTranslation();
  if (!settings) return null;

  const providerId = sessionModel?.provider || runtimeProvider || settings.provider;
  const provider = settings.providers.find((item) => item.name === providerId);
  const providerLabel = provider?.label || providerId || t("agent.unknownProvider");
  const model = sessionModel?.model || runtimeModel || settings.model_name || t("agent.unknownModel");
  const reasoningEffort = runtimeReasoningEffort !== undefined
    ? (sessionModel?.reasoning_effort || runtimeReasoningEffort)
    : (sessionModel?.reasoning_effort || settings.reasoning_effort);
  const effortKey = effortLabelKey(reasoningEffort);
  const effortLabel = effortKey ? t(effortKey) : t("settings.providerDefault");
  const sourceLabel = sessionModel?.source === "session" ? t("agent.sessionModel") : t("agent.inheritedModel");
  const popover = (
    <SelectionPopover
      settings={settings}
      providerId={providerId}
      providerLabel={providerLabel}
      model={model}
      reasoningEffort={reasoningEffort}
      sessionModel={sessionModel}
      onSelectionChange={onSelectionChange}
      onClearSelection={onClearSelection}
      placement={variant === "composer" ? "up" : "down"}
    />
  );

  if (variant === "composer") {
    return (
      <div
        className="hidden min-w-0 items-center gap-1.5 px-1 text-xs sm:flex"
        title={`${providerLabel} · ${model} · ${effortLabel}`}
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
        <span className="shrink-0 text-[11px] font-medium text-muted-foreground">{providerLabel}</span>
        <span className="shrink-0 text-muted-foreground/50" aria-hidden="true">·</span>
        <span
          className="max-w-[10rem] truncate font-mono text-[11px] text-muted-foreground"
          title={model}
        >
          {model}
        </span>
        <span
          className="hidden shrink-0 items-center gap-1 text-[11px] text-muted-foreground lg:inline-flex"
          title={`${t("agent.reasoningStrength")}: ${effortLabel}`}
        >
          <Cpu className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          {effortLabel}
        </span>
        {onSelectionChange && popover}
      </div>
    );
  }

  return (
    <div className="shrink-0 border-b border-border/70 bg-background px-4 py-2 sm:px-6">
      <div className="mx-auto flex max-w-3xl items-center gap-2 overflow-hidden text-xs">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
        <span className="shrink-0 text-[12px] font-medium text-foreground">{providerLabel}</span>
        <span className="text-muted-foreground/60">·</span>
        <span className="truncate font-mono text-[11px] text-muted-foreground" title={model}>{model}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {sourceLabel}
        </span>
        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <Cpu className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          {t("agent.reasoningStrength")}: {effortLabel}
        </span>
        {onSelectionChange && popover}
      </div>
    </div>
  );
}

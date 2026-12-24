import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Mic,
  Rocket,
  Settings2,
  ShieldCheck,
  Sparkles,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import type { LLMProviderOption, LLMSettings, SessionModelSelection } from "@/lib/api";
import { effortLabelKey } from "@/lib/reasoningEffort";
import { cn } from "@/lib/utils";

export type ComposerPermission = "ask" | "approve" | "auto" | "handsoff";
export type ComposerStyle = "concise" | "balanced" | "detailed";
export interface ComposerModelChoice {
  provider: string;
  model: string;
  reasoning_effort: string;
}

const PERMISSION_KEY = "kova_composer_permission_v1";
const STYLE_KEY = "kova_composer_style_v1";

const PERMISSIONS: Array<{
  id: ComposerPermission;
  labelKey:
    | "strategies.permissionAsk"
    | "strategies.permissionApprove"
    | "strategies.permissionAuto"
    | "strategies.permissionHandsOff";
  descKey:
    | "strategies.permissionAskDesc"
    | "strategies.permissionApproveDesc"
    | "strategies.permissionAutoDesc"
    | "strategies.permissionHandsOffDesc";
  icon: LucideIcon;
  activeClass: string;
}> = [
  {
    id: "ask",
    labelKey: "strategies.permissionAsk",
    descKey: "strategies.permissionAskDesc",
    icon: ShieldCheck,
    activeClass: "text-foreground",
  },
  {
    id: "approve",
    labelKey: "strategies.permissionApprove",
    descKey: "strategies.permissionApproveDesc",
    icon: Sparkles,
    activeClass: "text-[#A78BFA]",
  },
  {
    id: "auto",
    labelKey: "strategies.permissionAuto",
    descKey: "strategies.permissionAutoDesc",
    icon: Zap,
    activeClass: "text-[#58A6FF]",
  },
  {
    id: "handsoff",
    labelKey: "strategies.permissionHandsOff",
    descKey: "strategies.permissionHandsOffDesc",
    icon: Rocket,
    activeClass: "text-[#F472B6]",
  },
];

const STYLES: ComposerStyle[] = ["concise", "balanced", "detailed"];
const STYLE_LABEL_KEYS = {
  concise: "strategies.styleConcise",
  balanced: "strategies.styleBalanced",
  detailed: "strategies.styleDetailed",
} as const;

type ExpandedSection = "style" | "reasoning" | "model" | null;

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function loadStoredValue<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = window.localStorage.getItem(key) as T | null;
    return value && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function storeValue(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode can block storage; the choice still works for this session */
  }
}

export function useComposerPreferences() {
  const [permission, setPermissionState] = useState<ComposerPermission>(() =>
    loadStoredValue(PERMISSION_KEY, PERMISSIONS.map((item) => item.id), "auto"),
  );
  const [style, setStyleState] = useState<ComposerStyle>(() =>
    loadStoredValue(STYLE_KEY, STYLES, "concise"),
  );

  const setPermission = useCallback((next: ComposerPermission) => {
    setPermissionState(next);
    storeValue(PERMISSION_KEY, next);
  }, []);

  const setStyle = useCallback((next: ComposerStyle) => {
    setStyleState(next);
    storeValue(STYLE_KEY, next);
  }, []);

  return { permission, setPermission, style, setStyle };
}

export function PermissionSelector({
  permission,
  onChange,
  compact = false,
}: {
  permission: ComposerPermission;
  onChange: (next: ComposerPermission) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activePermission = PERMISSIONS.find((item) => item.id === permission) ?? PERMISSIONS[2];
  const PermissionIcon = activePermission.icon;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t("strategies.permissionLabel")}: ${t(activePermission.labelKey)}`}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          compact ? "text-muted-foreground hover:text-foreground" : activePermission.activeClass,
        )}
      >
        <PermissionIcon
          className={cn("h-4 w-4 shrink-0", compact && activePermission.activeClass)}
          strokeWidth={1.9}
          aria-hidden="true"
        />
        <span>{t(activePermission.labelKey)}</span>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={t("strategies.permissionLabel")}
          className="absolute bottom-full left-0 z-40 mb-2 w-[min(20rem,calc(100vw-3rem))] rounded-2xl border border-border bg-[#141416] p-2 text-start shadow-2xl"
        >
          {PERMISSIONS.map((item) => {
            const Icon = item.icon;
            const selected = item.id === permission;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(item.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-start transition-colors",
                  selected ? "bg-white/[0.06]" : "hover:bg-white/[0.04]",
                )}
              >
                <Icon
                  className={cn("mt-0.5 h-4 w-4 shrink-0", item.activeClass)}
                  strokeWidth={1.9}
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className={cn("block text-sm font-medium", item.activeClass)}>
                    {t(item.labelKey)}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                    {t(item.descKey)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function providerReasoningOptions(provider: LLMProviderOption | undefined): string[] {
  return provider?.reasoning_efforts ?? [];
}

export function BalancedSettingsMenu({
  settings,
  selection,
  onSelectionChange,
  onClearSelection,
  sessionModel,
  style,
  onStyleChange,
  compact = false,
}: {
  settings: LLMSettings | null;
  selection: ComposerModelChoice | null;
  onSelectionChange?: (selection: ComposerModelChoice) => void;
  onClearSelection?: () => void;
  sessionModel?: SessionModelSelection | null;
  style: ComposerStyle;
  onStyleChange: (style: ComposerStyle) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<ExpandedSection>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setExpanded(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setExpanded(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const providerId = selection?.provider ?? "";
  const model = selection?.model ?? "";
  const reasoningEffort = selection?.reasoning_effort ?? "";
  const providerOption = settings?.providers.find((item) => item.name === providerId);
  const providerLabel = settings && providerId
    ? providerOption?.label || providerId
    : t("strategies.modelLoading");
  const reasoningOptions = providerReasoningOptions(providerOption);
  const modelOptions = Array.from(
    new Set([
      ...(providerOption?.model_options ?? []),
      providerOption?.default_model ?? "",
      model,
    ].filter(Boolean)),
  );
  const reasoningLabel = reasoningEffort
    ? (() => {
        const key = effortLabelKey(reasoningEffort);
        return key ? t(key) : reasoningEffort;
      })()
    : t("strategies.reasoningDefault");
  const modelRowLabel = model ? `${providerLabel} · ${model}` : providerLabel;
  const canSelectModel = Boolean(settings && selection && onSelectionChange);

  const selectProvider = (nextProviderId: string) => {
    if (!settings || !onSelectionChange) return;
    const nextProvider = settings.providers.find((item) => item.name === nextProviderId);
    const nextModel =
      nextProvider?.model_options?.[0] || nextProvider?.default_model || settings.model_name;
    onSelectionChange({
      provider: nextProviderId,
      model: nextModel,
      reasoning_effort: "",
    });
  };

  const selectModel = (nextModel: string) => {
    if (!onSelectionChange || !selection) return;
    onSelectionChange({
      provider: selection.provider,
      model: nextModel,
      reasoning_effort: selection.reasoning_effort,
    });
  };

  const selectReasoning = (nextEffort: string) => {
    if (!onSelectionChange || !selection) return;
    onSelectionChange({
      provider: selection.provider,
      model: selection.model,
      reasoning_effort: nextEffort,
    });
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setOpen((current) => !current);
          setExpanded(null);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(
          "inline-flex h-8 items-center gap-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          compact
            ? "rounded-lg px-2 text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            : "rounded-full bg-[#232326] px-3 text-foreground hover:bg-[#2c2c30]",
        )}
      >
        {t("strategies.balanced")}
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t("strategies.balanced")}
          className="absolute bottom-full left-0 z-40 mb-2 max-h-[70vh] w-[min(20rem,calc(100vw-3rem))] overflow-y-auto rounded-2xl border border-border bg-[#141416] p-2 text-start shadow-2xl"
        >
          <div className="px-2 py-1">
            <button
              type="button"
              onClick={() => setExpanded((current) => (current === "style" ? null : "style"))}
              aria-expanded={expanded === "style"}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-sm transition-colors hover:bg-white/[0.04]"
            >
              <span className="text-foreground">{t("strategies.style")}</span>
              <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
                <span className="truncate">{t(STYLE_LABEL_KEYS[style])}</span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </span>
            </button>
            {expanded === "style" && (
              <div className="mb-1 ml-1 space-y-0.5 border-l border-border pl-2">
                {STYLES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      onStyleChange(item);
                      setExpanded(null);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-white/[0.05]",
                      item === style ? "text-[#58A6FF]" : "text-muted-foreground",
                    )}
                  >
                    {t(STYLE_LABEL_KEYS[item])}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                setExpanded((current) => (current === "reasoning" ? null : "reasoning"))
              }
              aria-expanded={expanded === "reasoning"}
              disabled={!canSelectModel}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-sm transition-colors hover:bg-white/[0.04] disabled:pointer-events-none disabled:opacity-60"
            >
              <span className="text-foreground">{t("strategies.reasoning")}</span>
              <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
                <span className="truncate">{reasoningLabel}</span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </span>
            </button>
            {expanded === "reasoning" && (
              <div className="mb-1 ml-1 space-y-0.5 border-l border-border pl-2">
                <button
                  type="button"
                  onClick={() => {
                    selectReasoning("");
                    setExpanded(null);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-white/[0.05]",
                    reasoningEffort === "" ? "text-[#58A6FF]" : "text-muted-foreground",
                  )}
                >
                  {t("strategies.reasoningDefault")}
                </button>
                {reasoningOptions.map((effort) => {
                  const key = effortLabelKey(effort);
                  return (
                    <button
                      key={effort}
                      type="button"
                      onClick={() => {
                        selectReasoning(effort);
                        setExpanded(null);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-white/[0.05]",
                        reasoningEffort === effort ? "text-[#58A6FF]" : "text-muted-foreground",
                      )}
                    >
                      {key ? t(key) : effort}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => setExpanded((current) => (current === "model" ? null : "model"))}
              aria-expanded={expanded === "model"}
              disabled={!canSelectModel}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-sm transition-colors hover:bg-white/[0.04] disabled:pointer-events-none disabled:opacity-60"
            >
              <span className="shrink-0 text-foreground">{t("strategies.model")}</span>
              <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
                <span className="truncate" title={modelRowLabel}>
                  {modelRowLabel}
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </span>
            </button>
            {expanded === "model" && settings && selection && (
              <div className="mb-1 space-y-2 rounded-xl border border-border bg-background/80 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-foreground">
                    {t("strategies.changeModel")}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                    {providerLabel}
                  </span>
                </div>
                <label className="block text-[10px] text-muted-foreground">
                  {t("strategies.provider")}
                  <select
                    value={providerId}
                    onChange={(event) => selectProvider(event.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-info"
                  >
                    {settings.providers.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] text-muted-foreground">
                  {t("strategies.model")}
                  <select
                    value={model}
                    onChange={(event) => selectModel(event.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-info"
                  >
                    {modelOptions.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span className="truncate font-mono" title={model}>
                    {model}
                  </span>
                  <button
                    type="button"
                    onClick={() => selectReasoning("")}
                    className="shrink-0 text-[#58A6FF] transition-colors hover:underline"
                  >
                    {t("strategies.providerDefault")}
                  </button>
                </div>
                {sessionModel?.source === "session" && onClearSelection && (
                  <button
                    type="button"
                    onClick={() => {
                      onClearSelection();
                      setOpen(false);
                      setExpanded(null);
                    }}
                    className="h-7 w-full rounded-md border border-border px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {t("agent.useInheritedModel")}
                  </button>
                )}
              </div>
            )}

            <Link
              to="/settings"
              onClick={() => {
                setOpen(false);
                setExpanded(null);
              }}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-2 text-sm text-foreground transition-colors hover:bg-white/[0.04]"
            >
              <span>{t("strategies.modelSettings")}</span>
              <Settings2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function getSpeechRecognition(): SpeechRecognitionConstructor | null {
  const speechWindow = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

export function ComposerMicButton({
  onTranscript,
  disabled = false,
}: {
  onTranscript: (text: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const toggleVoice = () => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition = getSpeechRecognition();
    if (!Recognition) {
      toast.error(t("strategies.voiceNotSupported"));
      return;
    }
    const recognition = new Recognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      let transcript = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal) transcript += result[0]?.transcript ?? "";
      }
      if (transcript.trim()) onTranscriptRef.current(transcript.trim());
    };
    recognition.onerror = () => {
      toast.error(t("strategies.voiceNotSupported"));
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
      toast.error(t("strategies.voiceNotSupported"));
    }
  };

  return (
    <button
      type="button"
      onClick={toggleVoice}
      disabled={disabled}
      aria-label={t("strategies.voiceInput")}
      aria-pressed={listening}
      title={listening ? t("strategies.voiceListening") : t("strategies.voiceInput")}
      className={cn(
        "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40",
        listening
          ? "bg-danger/15 text-danger"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Mic className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

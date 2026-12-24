import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUp,
  Download,
  Landmark,
  Loader2,
  Paperclip,
  Plus,
  Send,
  Square,
  Target,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { UploadedAttachment } from "@/lib/attachments";
import { buildChatPrompt, MAX_GOAL_CHARS, MAX_MESSAGE_CHARS, promptExceedsLimit } from "@/lib/chatPrompt";
import type { AgentActivity } from "@/stores/agent";
import {
  LiveRuntimeControl,
  LiveRuntimeStatus,
} from "@/components/chat/LiveRuntimePanel";

const CONNECTOR_CHECK_PROMPT =
  "List my trading connector profiles, show which one is selected, then check that selected connector. If it is not ready, tell me exactly what setup step is missing. Do not place or modify orders.";
const CONNECTOR_PORTFOLIO_PROMPT =
  "Use the selected trading connector profile to summarize my account, positions, concentration, cash, and portfolio risk. Do not place or modify orders.";

const ACCEPTED_FILE_TYPES =
  ".pdf,.docx,.xlsx,.xls,.pptx,.csv,.tsv,.txt,.md,.log,.json,.toml,.html,.xml,.rst,.png,.jpg,.jpeg,.gif,.bmp,.webp,.tiff";
const MAX_ATTACHMENT_COUNT = 5;
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const BLOCKED_EXTENSIONS = [
  ".exe", ".msi", ".bat", ".cmd", ".com", ".scr", ".app", ".dmg",
  ".so", ".dll", ".dylib", ".py", ".pyw", ".sh", ".bash", ".zsh",
  ".fish", ".ps1", ".yaml", ".yml", ".j2", ".jinja", ".jinja2",
  ".template", ".zip", ".rar", ".7z", ".tar", ".gz", ".tgz", ".bz2",
  ".xz",
];
const BLOCKED_FILENAMES = new Set(["dockerfile", "containerfile"]);

export type ComposerAttachment = UploadedAttachment;

export interface ComposerHandle {
  fill(prompt: string): void;
  focus(): void;
  submit(prompt: string): boolean | Promise<boolean>;
  setAttachments(attachments: ComposerAttachment[]): void;
  appendToInput(text: string): void;
}

interface Props {
  streaming: boolean;
  /** While streaming, a sent message queues behind the running turn instead of being refused. */
  canQueue?: boolean;
  activityVerb?: AgentActivity["verb"];
  hasCompletedTurn: boolean;
  showExport: boolean;
  canExport: boolean;
  goalComposerActive: boolean;
  deskMode: boolean;
  panels?: ReactNode;
  /** Compact controls (provider, model, reasoning effort) shown inside the input box toolbar. */
  toolbar?: ReactNode;
  onSubmit: (prompt: string, attachments: ComposerAttachment[]) => void | boolean | Promise<boolean | void>;
  onCancel: () => void;
  onExport: () => void;
  onStartGoal: () => void;
  onCancelGoal: () => void;
  onStartDesk: () => void;
  onCancelDesk: () => void;
}

export const Composer = memo(forwardRef<ComposerHandle, Props>(function Composer({
  streaming,
  canQueue = false,
  activityVerb,
  hasCompletedTurn,
  showExport,
  canExport,
  goalComposerActive,
  deskMode,
  panels,
  toolbar,
  onSubmit,
  onCancel,
  onExport,
  onStartGoal,
  onCancelGoal,
  onStartDesk,
  onCancelDesk,
}, ref) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const isComposingRef = useRef(false);
  /* Typing stays open during a turn when the message can queue behind it. */
  const inputLocked = streaming && !canQueue;
  const lastCompositionEndRef = useRef(0);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const [showUploadMenu, setShowUploadMenu] = useState(false);
  const uploadMenuRef = useRef<HTMLDivElement>(null);
  const uploadMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const focus = useCallback(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const submitPrompt = useCallback((prompt: string): boolean | Promise<boolean> => {
    if ((!prompt.trim() && attachments.length === 0) || inputLocked || uploading) return false;
    const submitted = prompt.trim();
    const limit = goalComposerActive ? MAX_GOAL_CHARS : MAX_MESSAGE_CHARS;
    const requestText = goalComposerActive ? submitted : buildChatPrompt(submitted, attachments, deskMode);
    if (promptExceedsLimit(requestText, limit)) {
      toast.error(t('agent.messageTooLong', { limit: limit.toLocaleString() }));
      return false;
    }
    setInput("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    const submittedAttachments = [...attachments];
    if (!goalComposerActive) setAttachments([]);
    const result = onSubmit(submitted, submittedAttachments);
    inputRef.current?.focus();
    if (typeof result === "object" && result !== null) {
      return Promise.resolve(result).then((accepted) => accepted !== false);
    }
    return result !== false;
  }, [attachments, goalComposerActive, inputLocked, onSubmit, deskMode, t, uploading]);

  useImperativeHandle(ref, () => ({
    fill(prompt: string) {
      setInput(prompt);
      requestAnimationFrame(() => {
        const composer = inputRef.current;
        if (!composer) return;
        composer.focus({ preventScroll: true });
        composer.style.height = "auto";
        composer.style.height = `${composer.scrollHeight}px`;
      });
    },
    focus,
    submit: submitPrompt,
    setAttachments(next: ComposerAttachment[]) {
      setAttachments(next);
    },
    appendToInput(text: string) {
      setInput((current) => (current.trim() ? `${current.trim()} ${text}` : text));
      inputRef.current?.focus({ preventScroll: true });
    },
  }), [focus, submitPrompt]);

  const handleSubmit = useCallback((event: FormEvent) => {
    event.preventDefault();
    submitPrompt(input);
  }, [input, submitPrompt]);

  const uploadFiles = useCallback(async (files: File[]) => {
    if (files.length === 0 || streaming || uploading) return;
    const remainingSlots = MAX_ATTACHMENT_COUNT - attachments.length;
    if (remainingSlots <= 0) {
      toast.error(t("agent.attachmentLimit", { count: MAX_ATTACHMENT_COUNT }));
      return;
    }
    const validFiles = files.filter((file) => {
      const lowered = file.name.toLowerCase();
      if (
        BLOCKED_FILENAMES.has(lowered)
        || BLOCKED_EXTENSIONS.some((extension) => lowered.endsWith(extension))
      ) {
        toast.error(t("agent.executablesNotAllowed"));
        return false;
      }
      if (file.size > MAX_FILE_SIZE) {
        toast.error(t("agent.fileSizeExceeds"));
        return false;
      }
      return true;
    });
    if (validFiles.length > remainingSlots) {
      toast.error(t("agent.attachmentLimit", { count: MAX_ATTACHMENT_COUNT }));
    }
    const accepted = validFiles.slice(0, remainingSlots);
    if (accepted.length === 0) return;

    setUploading(true);
    setShowUploadMenu(false);
    try {
      for (const file of accepted) {
        try {
          const result = await api.uploadFile(file);
          setAttachments((current) => [
            ...current,
            { filename: result.filename, filePath: result.file_path },
          ]);
          toast.success(t("agent.uploaded", { filename: result.filename }));
        } catch (error) {
          toast.error(t("agent.uploadFailed", {
            error: error instanceof Error ? error.message : "Unknown error",
          }));
        }
      }
    } finally {
      setUploading(false);
    }
  }, [attachments.length, streaming, t, uploading]);

  const handleFileSelect = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void uploadFiles(files);
  }, [uploadFiles]);

  const handlePaste = useCallback((event: ClipboardEvent<HTMLFormElement>) => {
    const files = Array.from(event.clipboardData.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void uploadFiles(files);
  }, [uploadFiles]);

  const handleDragEnter = useCallback((event: DragEvent<HTMLFormElement>) => {
    if (streaming || uploading) return;
    if (!Array.from(event.dataTransfer.types ?? []).includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  }, [streaming, uploading]);

  const handleDragLeave = useCallback((event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFiles(false);
  }, []);

  const handleDrop = useCallback((event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    void uploadFiles(Array.from(event.dataTransfer.files ?? []));
  }, [uploadFiles]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (uploadMenuRef.current && !uploadMenuRef.current.contains(event.target as Node)) {
        setShowUploadMenu(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setShowUploadMenu(false);
      uploadMenuTriggerRef.current?.focus();
    };
    if (showUploadMenu) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleEscape);
      return () => {
        document.removeEventListener("mousedown", handleClickOutside);
        document.removeEventListener("keydown", handleEscape);
      };
    }
  }, [showUploadMenu]);

  return (
    <form
      onSubmit={handleSubmit}
      onPaste={handlePaste}
      onDragEnter={handleDragEnter}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative space-y-2"
    >
      {draggingFiles && (
        <div role="status" className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center rounded-[20px] border-2 border-dashed border-primary bg-background/90 text-sm font-medium text-primary">
          {t("agent.dropFiles")}
        </div>
      )}
      {deskMode && (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-info/30 bg-info/10 px-2 py-1 text-[11px] font-medium text-info">
            <Users className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t("desk.title")}
            <button type="button" onClick={onCancelDesk} aria-label={t("desk.closeMode")} className="transition-colors hover:text-danger">
              <X className="h-3 w-3" />
            </button>
          </span>
        </div>
      )}
      {goalComposerActive && (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-info/30 bg-info/10 px-2 py-1 text-[11px] font-medium text-info">
            <Target className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t("agent.newResearchGoal")}
            <button type="button" onClick={onCancelGoal} className="transition-colors hover:text-danger">
              <X className="h-3 w-3" />
            </button>
          </span>
        </div>
      )}
      {panels}
      <LiveRuntimeStatus />
      {attachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {attachments.map((attachment, index) => (
            <span key={attachment.filePath} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-1 text-[11px] font-medium text-foreground">
              <Paperclip className="h-3 w-3 shrink-0" />
              <span className="truncate">{attachment.filename}</span>
              <button
                type="button"
                aria-label={t("agent.removeAttachment", { filename: attachment.filename })}
                onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                className="hover:text-danger transition-colors"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {uploading && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t("agent.uploading")}
        </div>
      )}
      <LiveRuntimeControl />
      {/* One calm surface: the textarea sits on top; attach (+), permissions,
          model controls, voice input, export and the primary send button share
          a quiet bottom row. */}
      <div className="rounded-[20px] border border-border/80 bg-card px-2 pb-2 pt-1 transition-colors focus-within:border-primary/50 has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-ring has-[textarea:focus-visible]:ring-offset-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPTED_FILE_TYPES}
          onChange={handleFileSelect}
          className="hidden"
        />
        <textarea
          ref={inputRef}
          dir="auto"
          value={input}
          rows={1}
          onChange={(e) => setInput(e.target.value)}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
            lastCompositionEndRef.current = Date.now();
          }}
          onInput={(e) => {
            const el = e.target as HTMLTextAreaElement;
            el.style.height = "auto";
            el.style.height = el.scrollHeight + "px";
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              const nativeEvent = e.nativeEvent as KeyboardEvent & { isComposing?: boolean };
              const justFinishedComposing = Date.now() - lastCompositionEndRef.current < 80;
              if (isComposingRef.current || nativeEvent.isComposing || nativeEvent.keyCode === 229) {
                return;
              }
              if (justFinishedComposing) {
                e.preventDefault();
                return;
              }
              e.preventDefault();
              submitPrompt(input);
            }
          }}
          placeholder={
            streaming && canQueue
              ? t("agent.queue.placeholder" as never)
              : streaming
              ? t(`agent.activity.verbs.${activityVerb ?? "working"}` as never)
              : goalComposerActive
              ? t("agent.describeGoal")
              : hasCompletedTurn
              ? t("agent.followUpPlaceholder" as never)
              : t("agent.placeholder")
          }
          aria-label={t("agent.messageInputLabel")}
          aria-readonly={inputLocked}
          className={[
            "block max-h-40 min-h-[52px] w-full resize-none overflow-y-auto bg-transparent px-3 pb-1 pt-3 text-[15px] leading-relaxed focus-visible:outline-none placeholder:text-muted-foreground/70",
            inputLocked ? "cursor-not-allowed text-muted-foreground/70" : "",
          ].join(" ")}
          readOnly={inputLocked}
        />
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 px-0.5">
          <div className="relative" ref={uploadMenuRef}>
            <button
              ref={uploadMenuTriggerRef}
              type="button"
              onClick={() => setShowUploadMenu((previous) => !previous)}
              disabled={streaming || uploading}
              aria-haspopup="menu"
              aria-expanded={showUploadMenu}
              aria-controls="agent-more-options-menu"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              title={t("agent.moreOptions")}
              aria-label={t("agent.moreOptions")}
            >
              <Plus className="h-4 w-4" strokeWidth={1.75} />
            </button>
            {showUploadMenu && (
              <div
                id="agent-more-options-menu"
                role="menu"
                className="absolute bottom-full end-0 z-50 mb-2 w-52 rounded-lg border border-border bg-popover py-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    fileInputRef.current?.click();
                    setShowUploadMenu(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted"
                >
                  <Paperclip className="h-4 w-4" strokeWidth={1.75} />
                  {t("agent.uploadFile")}
                </button>
                <div className="border-t my-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowUploadMenu(false);
                    onStartGoal();
                    inputRef.current?.focus();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted"
                >
                  <Target className="h-4 w-4" strokeWidth={1.75} />
                  {t("agent.researchGoal")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowUploadMenu(false);
                    onStartDesk();
                    inputRef.current?.focus();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted"
                >
                  <Users className="h-4 w-4" strokeWidth={1.75} />
                  {t("agent.agentDesk")}
                </button>
                <div className="border-t my-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowUploadMenu(false);
                    submitPrompt(CONNECTOR_CHECK_PROMPT);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted"
                >
                  <Landmark className="h-4 w-4" strokeWidth={1.75} />
                  {t("agent.checkConnector")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowUploadMenu(false);
                    submitPrompt(CONNECTOR_PORTFOLIO_PROMPT);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted"
                >
                  <Landmark className="h-4 w-4" strokeWidth={1.75} />
                  {t("agent.analyzePortfolio")}
                </button>
              </div>
            )}
          </div>
          {toolbar && (
            <div data-composer-toolbar className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              {toolbar}
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {showExport && (
              <button
                type="button"
                onClick={onExport}
                disabled={!canExport}
                className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-30"
                title={t("agent.exportChat")}
                aria-label={t("agent.exportChat")}
              >
                <Download className="h-4 w-4" strokeWidth={1.75} />
              </button>
            )}
            {streaming && canQueue && input.trim() && (
              <button
                type="submit"
                disabled={uploading}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-primary/40 text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
                title={t("agent.queue.send" as never)}
                aria-label={t("agent.queue.send" as never)}
              >
                <Send className="h-4 w-4" />
              </button>
            )}
            {streaming ? (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-destructive text-destructive-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                title={t("agent.stopGeneration")}
                aria-label={t("agent.stopGeneration")}
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={uploading || (goalComposerActive ? !input.trim() : (!input.trim() && attachments.length === 0))}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:bg-muted disabled:text-muted-foreground/50"
                title={t("agent.send")}
                aria-label={t("agent.send")}
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2.25} />
              </button>
            )}
          </div>
        </div>
      </div>
      <p className="mt-2 px-2 text-[11px] text-muted-foreground/80">{t("agent.inputHint")}</p>
    </form>
  );
}));

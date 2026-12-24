import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowUp, Loader2, Paperclip, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { api, type LLMSettings } from "@/lib/api";
import type { UploadedAttachment } from "@/lib/attachments";
import { cn } from "@/lib/utils";
import {
  BalancedSettingsMenu,
  ComposerMicButton,
  PermissionSelector,
  useComposerPreferences,
  type ComposerModelChoice,
  type ComposerPermission,
  type ComposerStyle,
} from "@/components/chat/ComposerMenus";

export type StrategyPermission = ComposerPermission;
export type StrategyPromptStyle = ComposerStyle;
export type StrategyModelSelection = ComposerModelChoice;

export interface StrategyComposerSubmission {
  prompt: string;
  attachments: UploadedAttachment[];
  model?: StrategyModelSelection;
  permission: StrategyPermission;
}

export interface StrategyComposerHandle {
  fill(prompt: string): void;
  clear(): void;
  focus(): void;
}

const MAX_ATTACHMENT_COUNT = 5;
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ACCEPTED_FILES =
  ".pdf,.docx,.xlsx,.xls,.pptx,.csv,.tsv,.txt,.md,.log,.json,.toml,.html,.xml,.rst,.png,.jpg,.jpeg,.gif,.bmp,.webp,.tiff";

interface Props {
  onSubmit: (submission: StrategyComposerSubmission) => void;
}

export const StrategyComposer = forwardRef<StrategyComposerHandle, Props>(
  function StrategyComposer({ onSubmit }, ref) {
    const { t } = useTranslation();
    const [input, setInput] = useState("");
    const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
    const [uploading, setUploading] = useState(false);
    const { permission, setPermission, style, setStyle } = useComposerPreferences();
    const [settings, setSettings] = useState<LLMSettings | null>(null);
    const [modelSelection, setModelSelection] = useState<StrategyModelSelection | null>(null);

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      let active = true;
      api
        .getLLMSettings()
        .then((loaded) => {
          if (!active) return;
          setSettings(loaded);
          setModelSelection({
            provider: loaded.provider,
            model: loaded.model_name,
            reasoning_effort: loaded.reasoning_effort || "",
          });
        })
        .catch(() => {
          /* The composer still accepts prompts; the model selector shows unavailable. */
        });
      return () => {
        active = false;
      };
    }, []);

    const focus = useCallback(() => {
      textareaRef.current?.focus({ preventScroll: true });
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        fill(prompt: string) {
          setInput(prompt);
          requestAnimationFrame(() => {
            const textarea = textareaRef.current;
            if (!textarea) return;
            textarea.focus({ preventScroll: true });
            textarea.style.height = "auto";
            textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
          });
        },
        clear() {
          setInput("");
          setAttachments([]);
          if (textareaRef.current) textareaRef.current.style.height = "auto";
        },
        focus,
      }),
      [focus],
    );

    const submit = useCallback(() => {
      if (uploading) return;
      const idea = input.trim();
      if (!idea && attachments.length === 0) return;
      onSubmit({
        prompt: idea || t("strategies.attachmentPrompt"),
        attachments,
        model: modelSelection ?? undefined,
        permission,
      });
    }, [attachments, input, modelSelection, onSubmit, permission, t, uploading]);

    const handleKeyDown = useCallback(
      (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          submit();
        }
      },
      [submit],
    );

    const appendTranscript = useCallback((transcript: string) => {
      setInput((current) => (current.trim() ? `${current.trim()} ${transcript}` : transcript));
    }, []);

    const uploadFiles = useCallback(
      async (files: File[]) => {
        if (files.length === 0 || uploading) return;
        const remaining = MAX_ATTACHMENT_COUNT - attachments.length;
        if (remaining <= 0) {
          toast.error(t("strategies.attachmentLimit", { count: MAX_ATTACHMENT_COUNT }));
          return;
        }
        if (files.length > remaining) {
          toast.error(t("strategies.attachmentLimit", { count: MAX_ATTACHMENT_COUNT }));
        }
        const accepted = files.slice(0, remaining).filter((file) => {
          if (file.size > MAX_FILE_SIZE) {
            toast.error(t("strategies.fileSizeExceeds"));
            return false;
          }
          return true;
        });
        if (accepted.length === 0) return;
        setUploading(true);
        try {
          for (const file of accepted) {
            try {
              const result = await api.uploadFile(file);
              setAttachments((current) => [
                ...current,
                { filename: result.filename, filePath: result.file_path },
              ]);
            } catch (error) {
              toast.error(
                t("strategies.uploadFailed", {
                  error: error instanceof Error ? error.message : t("settings.unknownError"),
                }),
              );
            }
          }
        } finally {
          setUploading(false);
        }
      },
      [attachments.length, t, uploading],
    );

    const handleFileSelect = useCallback(
      (event: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        void uploadFiles(files);
      },
      [uploadFiles],
    );

    const canSend = (input.trim().length > 0 || attachments.length > 0) && !uploading;

    return (
      <div className="mt-4 text-start">
        <div className="rounded-2xl border border-border bg-[#0b0b0d] p-3 shadow-sm transition-colors focus-within:border-[#38BDF8]/50">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              const element = event.target;
              element.style.height = "auto";
              element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
            }}
            onKeyDown={handleKeyDown}
            rows={3}
            placeholder={t("strategies.promptPlaceholder")}
            aria-label={t("strategies.composerLabel")}
            className="max-h-40 min-h-[72px] w-full resize-none overflow-y-auto bg-transparent px-1 py-1 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 placeholder:text-muted-foreground/80"
          />

          {attachments.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5 px-1">
              {attachments.map((attachment, index) => (
                <span
                  key={attachment.filePath}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-1 text-[11px] font-medium text-foreground"
                >
                  <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{attachment.filename}</span>
                  <button
                    type="button"
                    aria-label={t("strategies.removeAttachment", { filename: attachment.filename })}
                    onClick={() =>
                      setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))
                    }
                    className="transition-colors hover:text-danger"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {uploading && (
            <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              {t("strategies.uploading")}
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_FILES}
              onChange={handleFileSelect}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              aria-label={t("strategies.attachFiles")}
              title={t("strategies.attachFiles")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <Paperclip className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
            <PermissionSelector permission={permission} onChange={setPermission} />
            <BalancedSettingsMenu
              settings={settings}
              selection={modelSelection}
              onSelectionChange={setModelSelection}
              style={style}
              onStyleChange={setStyle}
            />
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <ComposerMicButton onTranscript={appendTranscript} />
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label={t("strategies.sendPrompt")}
                title={t("strategies.sendPrompt")}
                className={cn(
                  "inline-flex h-9 w-9 items-center justify-center rounded-full transition-all",
                  canSend
                    ? "bg-[#D7D7DB] text-black hover:bg-white"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowUp className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
          <span>{t("strategies.promptHint")}</span>
          <Link
            to="/quant-lab?tab=factors"
            className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            {t("strategies.factorLibrary")}
          </Link>
        </div>
      </div>
    );
  },
);

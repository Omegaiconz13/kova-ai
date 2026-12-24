import type { LLMSettings, SessionModelSelection } from "@/lib/api";
import {
  BalancedSettingsMenu,
  ComposerMicButton,
  PermissionSelector,
  useComposerPreferences,
  type ComposerModelChoice,
} from "@/components/chat/ComposerMenus";
import { ModelRuntimeBar } from "@/components/chat/ModelRuntimeBar";

interface Props {
  settings: LLMSettings | null;
  runtimeProvider?: string;
  runtimeModel?: string;
  runtimeReasoningEffort?: string;
  sessionModel?: SessionModelSelection | null;
  onSelectionChange?: (selection: { provider: string; model: string; reasoning_effort: string }) => void;
  onClearSelection?: () => void;
  onTranscript: (text: string) => void;
  voiceDisabled?: boolean;
}

/**
 * Composer controls for the main Chat page. Mirrors the Strategy Studio
 * composer: permission selector, Balanced settings menu and voice input.
 * The attach (+) and red send buttons stay owned by Composer itself.
 */
export function ChatComposerControls({
  settings,
  runtimeProvider,
  runtimeModel,
  runtimeReasoningEffort,
  sessionModel,
  onSelectionChange,
  onClearSelection,
  onTranscript,
  voiceDisabled,
}: Props) {
  const { permission, setPermission, style, setStyle } = useComposerPreferences();
  const providerId = sessionModel?.provider || runtimeProvider || settings?.provider || "";
  const model = sessionModel?.model || runtimeModel || settings?.model_name || "";
  const reasoningEffort = sessionModel?.reasoning_effort
    || (runtimeReasoningEffort !== undefined
      ? runtimeReasoningEffort
      : settings?.reasoning_effort)
    || "";
  const selection: ComposerModelChoice | null = providerId && model
    ? { provider: providerId, model, reasoning_effort: reasoningEffort }
    : null;

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
      <PermissionSelector permission={permission} onChange={setPermission} compact />
      <BalancedSettingsMenu
        settings={settings}
        selection={selection}
        onSelectionChange={onSelectionChange}
        onClearSelection={onClearSelection}
        sessionModel={sessionModel}
        style={style}
        onStyleChange={setStyle}
        compact
      />
      <ModelRuntimeBar
        variant="composer"
        settings={settings}
        runtimeProvider={runtimeProvider}
        runtimeModel={runtimeModel}
        runtimeReasoningEffort={runtimeReasoningEffort}
        sessionModel={sessionModel}
      />
      <div className="ml-auto flex items-center">
        <ComposerMicButton onTranscript={onTranscript} disabled={voiceDisabled} />
      </div>
    </div>
  );
}

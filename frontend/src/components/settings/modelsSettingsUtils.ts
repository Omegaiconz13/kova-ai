import type { CustomProviderProfile, LLMSettings } from "@/lib/api";

export interface LLMFormState {
  provider: string;
  model_name: string;
  base_url: string;
  temperature: number | "";
  timeout_seconds: number | "";
  max_retries: number | "";
  reasoning_effort: string;
}

export interface SettingsLoadError {
  key: "settings.loadLlmSettingsFailed";
  message: string | null;
}

export interface CustomDraft {
  label: string;
  base_url: string;
  api_key: string;
  model: string;
}

export type CustomStage = "testing" | "saving" | "activating" | null;

export function numberOrEmpty(value: string): number | "" {
  if (value === "") return "";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "";
}

export function toForm(settings: LLMSettings): LLMFormState {
  return {
    provider: settings.provider,
    model_name: settings.model_name,
    base_url: settings.base_url,
    temperature: settings.temperature,
    timeout_seconds: settings.timeout_seconds,
    max_retries: settings.max_retries,
    reasoning_effort: settings.reasoning_effort || "",
  };
}

export function customProfileId(label: string, existing: CustomProviderProfile[]): string {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 64) || "custom";
  const ids = new Set(existing.map((profile) => profile.id));
  let candidate = base;
  let suffix = 2;
  while (ids.has(candidate)) {
    const tail = `-${suffix++}`;
    candidate = `${base.slice(0, 64 - tail.length)}${tail}`;
  }
  return candidate;
}

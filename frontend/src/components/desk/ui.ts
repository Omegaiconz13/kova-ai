import type { TFunction } from "i18next";
import type en from "@/i18n/locales/en.json";
import type { ApiError } from "@/lib/api";

const deskControl = "inline-flex h-9 items-center justify-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
export const deskButton = `${deskControl} bg-card hover:bg-muted disabled:opacity-50 disabled:hover:bg-card`;
export const deskPrimary = `${deskControl} border-primary bg-primary text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted`;
export const deskField = "min-h-9 w-full min-w-0 rounded-md border border-border bg-card px-2.5 py-1.5 text-[13px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
export const deskPage = "mx-auto w-full min-w-0 max-w-[1440px] space-y-5 px-4 py-5 sm:px-6 lg:px-8";
export const deskDefinitionIdClass = "block break-all font-mono text-xs font-normal text-muted-foreground";

export type DeskErrorKey = ReturnType<typeof deskErrorKey>;

export function deskErrorKey(error: unknown) {
  const status = (error as Partial<ApiError> | undefined)?.status;
  switch (status) {
    case 0: return (error as ApiError).code === "request_timeout" ? "connection.requestTimeout" : "connection.requestFailed";
    case 400: return "desk.errors.invalidRequest";
    case 401: return "agent.authRequired";
    case 403: return "desk.errors.forbidden";
    case 404: return "desk.errors.notFound";
    case 409: return "desk.errors.conflict";
    case 422: return "desk.errors.invalidDefinition";
    case 429: return "desk.errors.rateLimit";
    default: return "desk.errors.requestFailed";
  }
}

export function deskTemplateCopy(id: string, t: TFunction) {
  const name = id.replace(/^builtin\//, "");
  if (!/^[a-z0-9_]+$/.test(name)) return undefined;
  const key = `desk.templateCatalog.${name as keyof typeof en.desk.templateCatalog}` as const;
  const title = t(`${key}.title`, { defaultValue: "" });
  return title ? { title, description: t(`${key}.description`) } : undefined;
}

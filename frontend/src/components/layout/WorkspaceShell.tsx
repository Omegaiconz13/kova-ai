import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PageHelp } from "./PageHelp";

export type WorkspaceTab<T extends string> = {
  id: T;
  label: string;
};

/**
 * Shared shell for the consolidated sidebar workspaces. The `dark` class
 * scopes Kova AI's Pure Black / Carbon / #232329 tokens to the workspace so it
 * keeps the trading palette even when the rest of the app is in light mode.
 */
export function WorkspaceShell<T extends string>({
  title,
  subtitle,
  tabs,
  active,
  onChange,
  children,
}: {
  title: string;
  subtitle?: string;
  tabs: readonly WorkspaceTab<T>[];
  active: T;
  onChange: (tab: T) => void;
  children: ReactNode;
}) {
  return (
    <div className="dark min-h-[calc(100vh-3rem)] bg-black text-foreground">
      <div className="mx-auto w-full max-w-[1500px] px-4 py-5 sm:px-6 lg:px-8">
        <header className="border-b border-border pb-4">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {subtitle ? (
            <p className="mt-1 max-w-3xl text-[13px] text-muted-foreground">{subtitle}</p>
          ) : null}
        </header>

        <PageHelp className="mt-4 rounded-xl border border-border bg-card/40" />

        <div
          role="tablist"
          aria-label={`${title} tabs`}
          className="mt-4 flex flex-wrap items-center gap-1 border-b border-border"
        >
          {tabs.map((tab) => {
            const selected = active === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onChange(tab.id)}
                className={cn(
                  "relative -mb-px inline-flex h-11 items-center whitespace-nowrap border-b-2 px-3 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-9",
                  selected
                    ? "border-[#38BDF8] font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="mt-5">{children}</div>
      </div>
    </div>
  );
}

import type { FC } from "react";
import { CheckCircle2, Circle, Loader2 } from "lucide-react";

export const PlanCard: FC<{ steps: Array<{ step: string; status: string }> }> = ({ steps }) => (
  <div className="rounded-lg border border-border/80 bg-card p-3 text-[13px]">
    {steps.map((step, index) => (
      <div key={`${index}-${step.step}`} className="flex items-center gap-2 py-1">
        <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground">
          {step.status === "completed" ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-success" strokeWidth={1.75} aria-hidden="true" />
          ) : step.status === "in_progress" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-info" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Circle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
        </span>
        <span className={step.status === "pending" ? "text-muted-foreground" : "text-foreground"}>{step.step}</span>
      </div>
    ))}
  </div>
);

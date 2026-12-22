import type { ReactNode } from "react";
import type { LiveStatus } from "@/hooks/useLiveResource";

export function DataState({
  status,
  onRetry,
  children,
  loadingLabel = "Loading live data…",
  unavailableLabel = "Live data unavailable",
  className = "",
}: {
  status: LiveStatus;
  onRetry?: () => void;
  children: ReactNode;
  loadingLabel?: string;
  unavailableLabel?: string;
  className?: string;
}) {
  if (status === "loading") {
    return (
      <div className={`landing-state landing-state--loading ${className}`} role="status" aria-busy="true">
        <span className="landing-state-dot" aria-hidden="true" />
        {loadingLabel}
      </div>
    );
  }
  if (status === "unavailable") {
    return (
      <div className={`landing-state landing-state--unavailable ${className}`} role="status">
        <span>{unavailableLabel}</span>
        {onRetry && (
          <button type="button" className="landing-link-btn" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }
  return <>{children}</>;
}

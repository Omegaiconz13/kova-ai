import type { LiveStatus } from "@/hooks/useLiveResource";

const LABELS: Record<LiveStatus, string> = {
  loading: "Loading",
  live: "Live",
  partial: "Partial",
  stale: "Stale",
  unavailable: "Unavailable",
};

export function LiveBadge({
  status,
  updatedAt,
  source,
}: {
  status: LiveStatus;
  updatedAt?: number | null;
  source?: string;
}) {
  const time = updatedAt
    ? `${new Date(updatedAt).toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "UTC",
        hour12: false,
      })} UTC`
    : null;

  return (
    <span className={`live-badge live-badge--${status}`} role="status">
      <span className="live-badge-dot" aria-hidden="true" />
      <span>{LABELS[status]}</span>
      {source && <span className="live-badge-meta">{source}</span>}
      {time && <span className="live-badge-meta">{time}</span>}
    </span>
  );
}

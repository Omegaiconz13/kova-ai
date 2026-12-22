type Tone = "dark" | "light" | "mono";

export function LandingMark({
  className = "",
  tone = "dark",
}: {
  className?: string;
  tone?: Tone;
}) {
  const frame = tone === "light" ? "#000000" : tone === "mono" ? "currentColor" : "#F5F5F7";
  const bracket = tone === "mono" ? "currentColor" : "#E50914";
  const core = tone === "mono" ? "currentColor" : "#38BDF8";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <polygon points="16,20 32,20 32,68 80,68 80,84 16,84" fill={frame} />
      <polygon points="46,16 84,16 84,54 68,54 68,32 46,32" fill={bracket} />
      <rect x="42" y="42" width="16" height="16" fill={core} />
    </svg>
  );
}

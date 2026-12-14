export function BrandMark({
  className = "h-6 w-6",
}: {
  className?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* Kova AI — Concept B "Aligned Axis". L-frame is white in dark mode via
          currentColor; the emerald block and cyan axis keep the brand colors. */}
      <polygon points="16,20 32,20 32,68 80,68 80,84 16,84" fill="#0A0E17" className="dark:fill-[#F8FAFC]" />
      <polygon points="46,16 84,16 84,54 68,54 68,32 46,32" fill="#10B981" />
      <rect x="42" y="42" width="16" height="16" fill="#06B6D4" />
    </svg>
  );
}

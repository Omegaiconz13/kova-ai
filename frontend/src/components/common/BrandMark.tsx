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
      {/* Kova AI — Concept B "Aligned Axis". In dark mode the L-frame is
          #F5F5F7; on light surfaces it falls back to pure black. */}
      <polygon points="16,20 32,20 32,68 80,68 80,84 16,84" fill="#000000" className="dark:fill-[#F5F5F7]" />
      <polygon points="46,16 84,16 84,54 68,54 68,32 46,32" fill="#E50914" />
      <rect x="42" y="42" width="16" height="16" fill="#38BDF8" />
    </svg>
  );
}

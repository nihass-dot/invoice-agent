/** Three copies of one form: the pink and canary carbons behind the white original. */
export function BrandMark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <g stroke="#11241c" strokeWidth="1.2">
        <rect x="8" y="7.5" width="13" height="15" rx="2" fill="#f49ab0" />
        <rect x="5.2" y="4.5" width="13" height="15" rx="2" fill="#ffd43b" />
        <rect x="2.4" y="1.5" width="13" height="15" rx="2" fill="#ffffff" />
        <path d="m5.6 9.2 2.4 2.4 4.4-5" fill="none" stroke="#15935f" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

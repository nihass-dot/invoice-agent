/** Lets its content rise in once. Pure CSS, off for people who ask for reduced motion. */
export function Reveal({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <div className={`rise ${className}`}>{children}</div>;
}

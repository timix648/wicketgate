// The Wicketgate mark: a lattice of points (ML-DSA, the signature every watcher uses, is lattice
// cryptography) with one green path cut through it: verified, then through. The path draws itself
// from the bottom-left point up to the top-right once when the page loads, and again on hover;
// with reduced motion it is simply there.
export function Logo({ size = 22 }: { size?: number }) {
  const pts = [5, 12, 19, 26];
  return (
    <svg className="wg-logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <style>{`
        .wg-logo .wg-dot { fill: var(--text); }
        .wg-logo .wg-path { stroke: var(--accent); stroke-dasharray: 46; stroke-dashoffset: 0; animation: wg-logo-draw 2.4s cubic-bezier(.45,.05,.4,1) .3s both; }
        .wg-logo:hover .wg-path, a:hover > .wg-logo .wg-path { animation: wg-logo-redraw 2s cubic-bezier(.45,.05,.4,1) both; }
        @keyframes wg-logo-draw { from { stroke-dashoffset: 46; } to { stroke-dashoffset: 0; } }
        @keyframes wg-logo-redraw { from { stroke-dashoffset: 46; } to { stroke-dashoffset: 0; } }
        @media (prefers-reduced-motion: reduce) { .wg-logo .wg-path, .wg-logo:hover .wg-path, a:hover > .wg-logo .wg-path { animation: none; } }
      `}</style>
      {pts.flatMap((x) => pts.map((y) => <rect key={`${x}-${y}`} className="wg-dot" x={x - 1.6} y={y - 1.6} width="3.2" height="3.2" />))}
      <path className="wg-path" d="M5 26 H12 V19 H19 V12 H26 V5" fill="none" strokeWidth="3.2" strokeLinejoin="miter" strokeLinecap="square" />
    </svg>
  );
}

// The site's few icons as inline SVG: one stroke weight, one size, crisp on every device (they
// replace text characters such as ⧉ ▾ ☾ that rendered differently from one font to the next).
import type { SVGProps } from "react";

const base = (p: SVGProps<SVGSVGElement>): SVGProps<SVGSVGElement> => ({
  width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8,
  strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false, ...p,
});

export const CopyIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15" /></svg>
);

export const CheckIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path className="check-path" d="M5 12.5l4.2 4.2L19 7" /></svg>
);

export const ChevronIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M6 9l6 6 6-6" /></svg>
);

/**
 * The theme toggle's mark: a sun whose rays pull in while a second disc slides across it, leaving
 * a crescent moon (an eclipse). Dark mode shows the moon; light mode the sun. Pure CSS transitions
 * on the SVG parts (.sun-core, .sun-rays, .eclipse), switched off for reduced motion.
 */
export const EclipseIcon = ({ dark }: { dark: boolean }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={`eclipse-icon${dark ? " is-dark" : ""}`}>
    <mask id="eclipse-mask">
      <rect x="0" y="0" width="24" height="24" fill="white" />
      <circle className="eclipse" cx="24" cy="4" r="7.5" fill="black" />
    </mask>
    <circle className="sun-core" cx="12" cy="12" r="5" fill="currentColor" mask="url(#eclipse-mask)" />
    <g className="sun-rays" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M12 1.8v2.4M12 19.8v2.4M1.8 12h2.4M19.8 12h2.4M4.8 4.8l1.7 1.7M17.5 17.5l1.7 1.7M4.8 19.2l1.7-1.7M17.5 6.5l1.7-1.7" />
    </g>
  </svg>
);

/** A seal with a check: the "verified" mark beside a batch that re-executed to what was submitted. */
export const VerifiedIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width={16} height={16} viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...p}>
    <polygon points="12.00,1.00 15.56,3.41 19.78,4.22 20.59,8.44 23.00,12.00 20.59,15.56 19.78,19.78 15.56,20.59 12.00,23.00 8.44,20.59 4.22,19.78 3.41,15.56 1.00,12.00 3.41,8.44 4.22,4.22 8.44,3.41" fill="currentColor" stroke="currentColor" strokeWidth={2.2} strokeLinejoin="round" />
    <path d="M7.6 12.3l3 3 5.8-6.2" fill="none" stroke="var(--bg)" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

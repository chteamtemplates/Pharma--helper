import React from 'react';

/**
 * Original geometric hexagon/molecule motif for Pharma-Helper.
 * Avoids generic medical-cross iconography.
 */
export function BrandMark({
  className = 'w-8 h-8',
  onAnimationEnd,
}: {
  className?: string;
  onAnimationEnd?: React.AnimationEventHandler<SVGSVGElement>;
}) {
  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      onAnimationEnd={onAnimationEnd}
      aria-hidden="true"
    >
      {/* Outer aromatic benzene-inspired hexagon */}
      <path
        d="M20 3.5L34.3 11.75V28.25L20 36.5L5.7 28.25V11.75L20 3.5Z"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
        className="text-[var(--ph-primary)]"
      />
      {/* Inner bond resonance ring */}
      <path
        d="M20 9.5L29.1 14.75V25.25L20 30.5L10.9 25.25V14.75L20 9.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="4 2.5"
        className="text-[var(--ph-primary)] opacity-75"
      />
      {/* Molecular vertex nodes */}
      <circle cx="20" cy="3.5" r="2.3" className="fill-[var(--ph-primary)]" />
      <circle cx="34.3" cy="28.25" r="2.3" className="fill-[var(--ph-primary)]" />
      <circle cx="5.7" cy="28.25" r="2.3" className="fill-[var(--ph-primary)]" />
      {/* Warm amber focal stereocenter */}
      <circle cx="20" cy="20" r="3.4" className="fill-[var(--ph-accent)]" />
    </svg>
  );
}

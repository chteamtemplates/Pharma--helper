import React from 'react';

/**
 * Fixed production brand mark for Pharma-Helper.
 * Geometric open hexagonal benzene-ring monogram "P" with two molecular node dots
 * using the Bordeaux theme tokens.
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
      {/* Subtle hexagonal duotone plate */}
      <path
        d="M20 4.2L33.68 12.1V27.9L20 35.8L6.32 27.9V12.1L20 4.2Z"
        className="fill-[var(--ph-primary)]"
        fillOpacity="var(--ph-duotone-opacity, 0.14)"
      />
      {/* Open benzene-ring hexagon border */}
      <path
        d="M25.5 7.4L33.68 12.1V27.9L20 35.8L6.32 27.9V12.1L20 4.2"
        stroke="var(--ph-primary)"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Crisp geometric monogram "P" */}
      <path
        d="M15.2 27.4V13.2H21.1C23.85 13.2 25.65 14.85 25.65 17.35C25.65 19.85 23.85 21.5 21.1 21.5H15.2"
        stroke="var(--ph-text)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Two molecular node dots */}
      <circle cx="20" cy="4.2" r="2.2" fill="var(--ph-primary-text)" />
      <circle cx="33.68" cy="27.9" r="2.1" fill="var(--ph-primary)" />
    </svg>
  );
}

/**
 * Fixed Schibsted Grotesk wordmark:
 * "Pharma" (700) + "-" (Bordeaux accent) + "Helper" (400 secondary), tracking -0.025em.
 */
export function BrandWordmark({ className = 'text-[17px]' }: { className?: string }) {
  return (
    <span
      dir="ltr"
      translate="no"
      className={`notranslate font-brand inline-flex items-baseline whitespace-nowrap shrink-0 leading-none select-none ${className}`}
    >
      <span className="font-bold text-[var(--ph-text)]">Pharma</span>
      <span className="font-semibold text-[var(--ph-primary-text)] mx-[0.5px]">-</span>
      <span className="font-normal text-[var(--ph-text-muted)]">Helper</span>
    </span>
  );
}

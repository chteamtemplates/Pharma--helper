import React from 'react';

export interface DuotoneIconProps {
  className?: string;
  strokeWidth?: number;
  'aria-hidden'?: boolean;
}

const DUOTONE_OPACITY = 0.14;

function SvgBase({
  className = 'h-5 w-5',
  strokeWidth = 1.6,
  children,
  'aria-hidden': ariaHidden = true,
}: DuotoneIconProps & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={ariaHidden}
    >
      {children}
    </svg>
  );
}

/* ── Navigation Icons ────────────────────────────────────────── */

export function IconHome(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M3.5 10.5L12 3.5l8.5 7V19a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a1 1 0 0 0-1-1h-3a1 1 0 0 0-1 1v5.5H5A1.5 1.5 0 0 1 3.5 19v-8.5Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M3.5 10.5L12 3.5l8.5 7" />
      <path d="M5.5 9.2V19a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V9.2" />
      <path d="M9.5 20.5V15a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v5.5" />
    </SvgBase>
  );
}

export function IconPractice(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <rect
        x="4"
        y="3.5"
        width="16"
        height="17"
        rx="2.5"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <rect x="4" y="3.5" width="16" height="17" rx="2.5" />
      <path d="M8.25 9h7.5" />
      <path d="M8.25 13h4.5" />
      <path d="M13.5 16.25l1.4 1.4 2.85-3.15" />
    </SvgBase>
  );
}

export function IconExams(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="13"
        r="7.5"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="13" r="7.5" />
      <path d="M12 9v4l2.75 1.75" />
      <path d="M9.5 3h5" />
      <path d="M12 3v2.5" />
    </SvgBase>
  );
}

export function IconRevise(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <rect
        x="4"
        y="6.5"
        width="14"
        height="13.5"
        rx="2.5"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <rect x="4" y="6.5" width="14" height="13.5" rx="2.5" />
      <path d="M7.5 6.5V5A1.5 1.5 0 0 1 9 3.5h9.5A1.5 1.5 0 0 1 20 5v10.5a1.5 1.5 0 0 1-1.5 1.5H18" />
      <path d="M8 11.5h6" />
      <path d="M8 15h3.5" />
    </SvgBase>
  );
}

export function IconAnalytics(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M4 19.5V14h3.5v5.5H4Zm6.25 0V9.5h3.5v10h-3.5Zm6.25 0V5H20v14.5h-3.5Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M3.5 19.5h17" />
      <rect x="4.5" y="13.5" width="3" height="6" rx="0.75" />
      <rect x="10.5" y="9.5" width="3" height="10" rx="0.75" />
      <rect x="16.5" y="5" width="3" height="14.5" rx="0.75" />
    </SvgBase>
  );
}

export function IconLibrary(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12 6.2c-1.8-1.2-4.6-1.7-7.5-1.2a1 1 0 0 0-.8 1v11.8a1 1 0 0 0 1.2 1c2.5-.5 5.2 0 7.1 1.2 1.9-1.2 4.6-1.7 7.1-1.2a1 1 0 0 0 1.2-1V6a1 1 0 0 0-.8-1c-2.9-.5-5.7 0-7.5 1.2Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12 6.5c-1.8-1.2-4.6-1.7-7.5-1.2a1 1 0 0 0-.8 1v11.6a1 1 0 0 0 1.2 1c2.5-.5 5.2 0 7.1 1.1" />
      <path d="M12 6.5c1.8-1.2 4.6-1.7 7.5-1.2a1 1 0 0 1 .8 1v11.6a1 1 0 0 1-1.2 1c-2.5-.5-5.2 0-7.1 1.1" />
      <path d="M12 6.5V20" />
    </SvgBase>
  );
}

export function IconProfile(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="8.25"
        r="3.5"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="8.25" r="3.5" />
      <path d="M5 19.5c.8-3.4 3.6-5.25 7-5.25s6.2 1.85 7 5.25" />
    </SvgBase>
  );
}

export function IconAdmin(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12 3.5l7 2.8v5.1c0 4.5-3 7.8-7 9.1-4-1.3-7-4.6-7-9.1V6.3l7-2.8Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12 3.5l7 2.8v5.1c0 4.5-3 7.8-7 9.1-4-1.3-7-4.6-7-9.1V6.3l7-2.8Z" />
      <path d="M9.4 12.2l1.8 1.8 3.6-3.8" />
    </SvgBase>
  );
}

export function IconLogout(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M14.5 7.5V5.5A1.5 1.5 0 0 0 13 4H6a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 6 20h7a1.5 1.5 0 0 0 1.5-1.5v-2" />
      <path d="M10 12h10" />
      <path d="M16.75 8.75L20 12l-3.25 3.25" />
    </SvgBase>
  );
}

/* ── UI & Control Icons ──────────────────────────────────────── */

export function IconSearch(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="11"
        cy="11"
        r="6.25"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="11" cy="11" r="6.25" />
      <path d="M15.75 15.75L20 20" />
    </SvgBase>
  );
}

export function IconSun(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="12"
        r="4"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3 12h2M19 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </SvgBase>
  );
}

export function IconMoon(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M19.5 14.3A7.5 7.5 0 0 1 9.7 4.5a7.5 7.5 0 1 0 9.8 9.8Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M19.5 14.3A7.5 7.5 0 0 1 9.7 4.5a7.5 7.5 0 1 0 9.8 9.8Z" />
    </SvgBase>
  );
}

export function IconGlobe(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="12"
        r="8.25"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="12" r="8.25" />
      <path d="M3.75 12h16.5" />
      <path d="M12 3.75c2.2 2.2 3.25 5.15 3.25 8.25S14.2 18.05 12 20.25c-2.2-2.2-3.25-5.15-3.25-8.25S9.8 5.95 12 3.75Z" />
    </SvgBase>
  );
}

export function IconChevronDown(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M6.5 9.5L12 15l5.5-5.5" />
    </SvgBase>
  );
}

export function IconChevronRight(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M9.5 6.5L15 12l-5.5 5.5" />
    </SvgBase>
  );
}

export function IconArrowRight(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M5 12h14" />
      <path d="M13.5 6.5L19 12l-5.5 5.5" />
    </SvgBase>
  );
}

export function IconX(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </SvgBase>
  );
}

export function IconCheck(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </SvgBase>
  );
}

export function IconSliders(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" fill="var(--ph-primary)" fillOpacity={DUOTONE_OPACITY} />
      <circle cx="9" cy="17" r="2" fill="var(--ph-primary)" fillOpacity={DUOTONE_OPACITY} />
    </SvgBase>
  );
}

export function IconKeyboard(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <rect
        x="3"
        y="6"
        width="18"
        height="12"
        rx="2.5"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <rect x="3" y="6" width="18" height="12" rx="2.5" />
      <path d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M7.5 14h9" />
    </SvgBase>
  );
}

export function IconPlay(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M7.5 5.5l11 6.5-11 6.5V5.5Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M7.5 5.5l11 6.5-11 6.5V5.5Z" />
    </SvgBase>
  );
}

export function IconLayers(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12 3.75L20 8l-8 4.25L4 8l8-4.25Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12 3.75L20 8l-8 4.25L4 8l8-4.25Z" />
      <path d="M4 12.25l8 4.25 8-4.25" />
      <path d="M4 16.5l8 4.25 8-4.25" />
    </SvgBase>
  );
}

/* ── KPI / Metric Icons ──────────────────────────────────────── */

export function IconTarget(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="12"
        r="8.25"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="12" r="8.25" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </SvgBase>
  );
}

export function IconFlame(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12.2 3.2c.6 2.8-1 4.8-2.3 6.2-1.6 1.7-2.4 3.4-2.4 5.1a4.5 4.5 0 0 0 9 0c0-2.7-1.4-5.2-4.3-7.3v0"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12.2 3.2c.6 2.8-1 4.8-2.3 6.2-1.6 1.7-2.4 3.4-2.4 5.1a4.5 4.5 0 0 0 9 0c0-2.2-.9-4.2-2.7-6.1-.4 1.3-1.2 2.2-2.1 2.7" />
      <path d="M12 19a2 2 0 0 1-2-2c0-1 .5-1.9 2-3.2 1.5 1.3 2 2.2 2 3.2a2 2 0 0 1-2 2Z" />
    </SvgBase>
  );
}

export function IconTrendingUp(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M4 17l5-5 4 4 7-8v11H4v-2Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M4 16.5l5-5 4 4 7-7.5" />
      <path d="M15.5 8H20v4.5" />
    </SvgBase>
  );
}

export function IconAward(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="9.25"
        r="5.25"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="9.25" r="5.25" />
      <path d="M9.2 13.9L8 20.5l4-2.25 4 2.25-1.2-6.6" />
    </SvgBase>
  );
}

export function IconClock(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <circle
        cx="12"
        cy="12"
        r="8.25"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <circle cx="12" cy="12" r="8.25" />
      <path d="M12 7.5V12l3 2" />
    </SvgBase>
  );
}

/* ── 2e Année Pharmacie Module Icons (All 8) ────────────────── */

export function IconModBiochimie(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12 3.5l6.5 3.75v7.5L12 18.5l-6.5-3.75v-7.5L12 3.5Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12 3.5l6.5 3.75v7.5L12 18.5l-6.5-3.75v-7.5L12 3.5Z" />
      <path d="M12 7l3.5 2v4L12 15l-3.5-2V9L12 7Z" />
      <path d="M12 18.5V21" />
      <circle cx="18.5" cy="7.25" r="1.15" fill="var(--ph-primary)" stroke="none" />
    </SvgBase>
  );
}

export function IconModChimieAnalytique(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M7.5 15.5l-2 4h13l-2-4h-9Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M9.5 4h5" />
      <path d="M10.5 4v5.2l-5 9.2A1.5 1.5 0 0 0 6.8 20.5h10.4a1.5 1.5 0 0 0 1.3-2.1l-5-9.2V4" />
      <path d="M7.6 15.2h8.8" />
      <circle cx="10.5" cy="17.6" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="13.6" cy="16.9" r="0.7" fill="currentColor" stroke="none" />
    </SvgBase>
  );
}

export function IconModPhysiopathologie(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12 19.5c-4.5-3.2-8-6.4-8-10.3a4.3 4.3 0 0 1 8-2.2 4.3 4.3 0 0 1 8 2.2c0 3.9-3.5 7.1-8 10.3Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12 19.5c-4.5-3.2-8-6.4-8-10.3a4.3 4.3 0 0 1 8-2.2 4.3 4.3 0 0 1 8 2.2c0 3.9-3.5 7.1-8 10.3Z" />
      <path d="M6.5 11.5h2.5l1.5-2.6 2.1 5.1 1.4-2.5h3.5" />
    </SvgBase>
  );
}

export function IconModBiophysique(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M3.5 12c2-6 4.5-6 6.5 0s4.5 6 6.5 0 2.8-4 4-4v4H3.5Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M3.5 18.5h17" />
      <path d="M3.5 12c1.9-5.8 4.4-5.8 6.4 0s4.4 5.8 6.4 0c1-3 2.5-4.5 4.2-4.5" />
      <circle cx="12" cy="12" r="1.15" fill="var(--ph-primary)" stroke="none" />
    </SvgBase>
  );
}

export function IconModBotanique(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M5.5 18.5c0-8.2 5.4-13.5 13-13.5 0 7.6-5.3 13-13 13.5Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M5.5 18.5c0-8.2 5.4-13.5 13-13.5 0 7.6-5.3 13-13 13.5Z" />
      <path d="M5.5 18.5L15 9" />
      <path d="M10.5 13.5V9.8M10.5 13.5h3.6" />
    </SvgBase>
  );
}

export function IconModChimieMinerale(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M12 3.2L19 9.5 12 20.8 5 9.5 12 3.2Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M12 3.2L19 9.5 12 20.8 5 9.5 12 3.2Z" />
      <path d="M5 9.5h14" />
      <path d="M12 3.2L9.2 9.5 12 20.8l2.8-11.3L12 3.2Z" />
    </SvgBase>
  );
}

export function IconModGenetique(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <rect
        x="7"
        y="4"
        width="10"
        height="16"
        rx="5"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M7.5 4c0 4.5 9 4.5 9 8s-9 3.5-9 8" />
      <path d="M16.5 4c0 4.5-9 4.5-9 8s9 3.5 9 8" />
      <path d="M8.5 6.8h7M9 12h6M8.5 17.2h7" />
    </SvgBase>
  );
}

export function IconModBiostatistiques(props: DuotoneIconProps) {
  return (
    <SvgBase {...props}>
      <path
        d="M4 18.5c3.5 0 4.5-11 8-11s4.5 11 8 11H4Z"
        fill="var(--ph-primary)"
        fillOpacity={DUOTONE_OPACITY}
        stroke="none"
      />
      <path d="M3.5 18.5h17" />
      <path d="M4 18.5c3.2 0 4.3-11 8-11s4.8 11 8 11" />
      <path d="M12 7.5v11" strokeDasharray="2 2" />
    </SvgBase>
  );
}

export function IconModDefault(props: DuotoneIconProps) {
  return <IconLayers {...props} />;
}

export function getModuleIcon(codeOrTitle?: string | null): React.ComponentType<DuotoneIconProps> {
  const s = (codeOrTitle ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (s.includes('biochim') || s.includes('bioch') || s.includes('biochem') || s.includes('كيمياء حيوية')) return IconModBiochimie;
  if (s.includes('analyt') || s.includes('chim-ana') || s.includes('تحليلية')) return IconModChimieAnalytique;
  if (s.includes('physiopath') || s.includes('physio') || s.includes('فيزيولوجيا')) return IconModPhysiopathologie;
  if (s.includes('biophys') || s.includes('فيزياء حيوية')) return IconModBiophysique;
  if (s.includes('botan') || s.includes('bota') || s.includes('نبات')) return IconModBotanique;
  if (s.includes('miner') || s.includes('chim-min') || s.includes('inorganic') || s.includes('معدنية')) return IconModChimieMinerale;
  if (s.includes('genet') || s.includes('وراثة')) return IconModGenetique;
  if (s.includes('stat') || s.includes('إحصاء') || s.includes('احصاء')) return IconModBiostatistiques;
  return IconModDefault;
}

/* ── Dashed Empty-State Emblem ───────────────────────────────── */

export function EmptyStateEmblem({
  icon: Icon,
  className = '',
}: {
  icon: React.ComponentType<DuotoneIconProps>;
  className?: string;
}) {
  return (
    <div
      className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-dashed border-[var(--ph-border-strong)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] ${className}`}
      aria-hidden="true"
    >
      <Icon className="h-5 w-5" />
    </div>
  );
}

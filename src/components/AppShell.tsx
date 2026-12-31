import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BrandMark, BrandWordmark } from './BrandMark';
import { CommandPalette } from './CommandPalette';
import { LifeBuoy, MoreHorizontal, Send, Sparkles } from 'lucide-react';
import { ContactSupportModal } from './ContactSupportModal';
import {
  IconAdmin,
  IconAnalytics,
  IconChevronDown,
  IconExams,
  IconHome,
  IconLibrary,
  IconLogout,
  IconMoon,
  IconPractice,
  IconProfile,
  IconRevise,
  IconSearch,
  IconSun,
  type DuotoneIconProps,
} from './icons/DuotoneIcons';
import { useI18n, type Locale } from '../i18n/I18nContext';
import { useTheme } from './ThemeProvider';
import { type ApiUser, type ModuleItem } from '../lib/api';

export type AppRoute = 'home' | 'practice' | 'exams' | 'revise' | 'studio' | 'analytics' | 'library' | 'me' | 'admin';

interface AppShellProps {
  user: ApiUser;
  modules: ModuleItem[];
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onOpenPracticeTarget: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

const LOCALE_OPTIONS: Array<{ value: Locale; label: string; dir: 'ltr' | 'rtl' }> = [
  { value: 'fr', label: 'FR', dir: 'ltr' },
  { value: 'ar', label: 'ع', dir: 'rtl' },
  { value: 'en', label: 'EN', dir: 'ltr' },
];

export function AppShell({
  user,
  modules,
  activeRoute,
  onNavigate,
  onOpenPracticeTarget,
  onLogout,
  children,
}: AppShellProps) {
  const { locale, dir, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [commandOpen, setCommandOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<{ x: number; width: number; visible: boolean }>({
    x: 0,
    width: 0,
    visible: false,
  });

  const canAccessStaffConsole = user.role === 'admin' || user.role === 'moderator';
  const localizedRole =
    user.role === 'admin'
      ? t('common.roleAdmin')
      : user.role === 'moderator'
        ? t('common.roleModerator')
        : t('common.roleStudent');

  const coreNavItems: Array<{
    id: AppRoute;
    label: string;
    icon: React.ComponentType<DuotoneIconProps>;
  }> = [
    { id: 'home', label: t('nav.home'), icon: IconHome },
    { id: 'practice', label: t('nav.practice'), icon: IconPractice },
    { id: 'exams', label: t('nav.exams'), icon: IconExams },
    { id: 'revise', label: t('nav.revise'), icon: IconRevise },
    { id: 'studio', label: t('nav.studio'), icon: Sparkles },
    { id: 'analytics', label: t('nav.analytics'), icon: IconAnalytics },
    { id: 'library', label: t('nav.library'), icon: IconLibrary },
  ];

  const isCoreRouteActive = coreNavItems.some((item) => item.id === activeRoute);

  const measureIndicator = useCallback(() => {
    const navEl = navRef.current;
    const btnEl = tabRefs.current[activeRoute];
    if (!navEl || !btnEl || !isCoreRouteActive) {
      setIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    const navRect = navEl.getBoundingClientRect();
    const btnRect = btnEl.getBoundingClientRect();
    const x = btnRect.left - navRect.left;
    const width = btnRect.width;
    setIndicator({ x, width, visible: width > 0 });
  }, [activeRoute, isCoreRouteActive]);

  useLayoutEffect(() => {
    measureIndicator();
    const raf = requestAnimationFrame(measureIndicator);
    return () => cancelAnimationFrame(raf);
  }, [measureIndicator, locale, dir]);

  useEffect(() => {
    const navEl = navRef.current;
    if (!navEl) return;
    const observer = new ResizeObserver(() => measureIndicator());
    observer.observe(navEl);
    window.addEventListener('resize', measureIndicator);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measureIndicator);
    };
  }, [measureIndicator]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!menuOpen && !moreOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (menuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (moreOpen && moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setMoreOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, moreOpen]);

  const initials = (user.fullName || user.username || 'P')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div className="min-h-screen bg-[var(--ph-bg)] text-[var(--ph-text)] flex flex-col">
      {/* Single streamlined sticky translucent header */}
      <header className="sticky top-0 z-30 border-b border-[var(--ph-border)] ph-header-glass">
        <div className="mx-auto max-w-7xl px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4">
          {/* Brand */}
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="group flex items-center gap-2 sm:gap-2.5 whitespace-nowrap min-w-0 cursor-pointer rounded-[var(--ph-radius-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ph-primary)]"
          >
            <BrandMark className="h-7 w-7 shrink-0 transition-transform duration-150 ph-ease group-hover:scale-[1.04] group-active:scale-[0.96]" />
            <BrandWordmark className="text-sm sm:text-[15px] truncate" />
          </button>

          {/* 5 Core student destinations with GPU sliding active indicator */}
          <nav
            ref={navRef}
            aria-label="Primary navigation"
            className="hidden md:flex relative items-center gap-1 rounded-[var(--ph-radius-inner)] bg-[var(--ph-surface)]/80 border border-[var(--ph-border)] p-1"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-[var(--ph-radius-control)] bg-[var(--ph-surface-elevated)] border border-[var(--ph-border-strong)] shadow-sm transition-[transform,width,opacity] duration-[220ms] ph-ease will-change-transform"
              style={{
                width: indicator.width,
                transform: `translate3d(${indicator.x}px, 0, 0)`,
                opacity: indicator.visible ? 1 : 0,
              }}
            />
            {coreNavItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    tabRefs.current[item.id] = el;
                  }}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative z-10 inline-flex items-center gap-2 rounded-[var(--ph-radius-control)] px-3 py-1.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer active:scale-[0.985] ${
                    isActive
                      ? 'text-[var(--ph-text)]'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors ${
                      isActive ? 'text-[var(--ph-primary-text)]' : 'text-[var(--ph-text-subtle)]'
                    }`}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Compact right utility cluster: Ctrl+K trigger + Avatar Menu */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label={t('command.openAria')}
              className="inline-flex h-9 items-center gap-2 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 text-xs text-[var(--ph-text-muted)] transition-colors duration-150 hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer active:scale-[0.985]"
            >
              <IconSearch className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden lg:inline">{t('nav.quickJump')}</span>
              <span translate="no" className="notranslate hidden sm:inline-flex ph-kbd">
                Ctrl K
              </span>
            </button>

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label={t('nav.me')}
                className={`inline-flex h-9 items-center gap-2 rounded-[var(--ph-radius-control)] border px-2 transition-colors duration-150 cursor-pointer active:scale-[0.985] ${
                  menuOpen || activeRoute === 'me' || activeRoute === 'library' || activeRoute === 'admin'
                    ? 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]'
                    : 'border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-border-strong)]'
                }`}
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-[var(--ph-radius-badge)] bg-[var(--ph-primary)] text-[11px] font-semibold text-white">
                  {initials}
                </span>
                <IconChevronDown className="h-3.5 w-3.5 text-[var(--ph-text-muted)]" />
              </button>

              {menuOpen ? (
                <div
                  role="menu"
                  className="absolute end-0 mt-2 w-64 rounded-[var(--ph-radius-card)] border border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] p-2 shadow-xl space-y-1.5 z-40"
                >
                  <div className="px-2.5 py-2 border-b border-[var(--ph-border)]">
                    <p className="truncate text-sm font-semibold text-[var(--ph-text)]">
                      {user.fullName}
                    </p>
                    <p className="truncate text-xs text-[var(--ph-text-subtle)]">
                      <span dir="ltr">@{user.username}</span> · {localizedRole}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigate('library');
                    }}
                    className={`w-full flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm transition-colors cursor-pointer ${
                      activeRoute === 'library'
                        ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] font-medium'
                        : 'text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)]'
                    }`}
                  >
                    <IconLibrary className="h-4 w-4 shrink-0" />
                    <span>{t('nav.library')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigate('me');
                    }}
                    className={`w-full flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm transition-colors cursor-pointer ${
                      activeRoute === 'me'
                        ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] font-medium'
                        : 'text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)]'
                    }`}
                  >
                    <IconProfile className="h-4 w-4 shrink-0" />
                    <span>{t('nav.me')}</span>
                  </button>

                  {canAccessStaffConsole ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onNavigate('admin');
                      }}
                      className={`w-full flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm transition-colors cursor-pointer ${
                        activeRoute === 'admin'
                          ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] font-medium'
                          : 'text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)]'
                      }`}
                    >
                      <IconAdmin className="h-4 w-4 shrink-0" />
                      <span>{user.role === 'admin' ? t('nav.admin') : t('nav.moderator')}</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setContactOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm text-[var(--ph-text-muted)] transition-colors hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)] cursor-pointer"
                  >
                    <LifeBuoy className="h-4 w-4 shrink-0" />
                    <span>{t('landingPreview.contactLabel')}</span>
                  </button>

                  <a
                    href="https://t.me/Chahine00"
                    target="_blank"
                    rel="noopener noreferrer"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="w-full flex items-center justify-between gap-2 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm text-[var(--ph-text-muted)] transition-colors hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)]"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Send className="h-4 w-4 shrink-0" />
                      <span>{t('contact.telegramLabel')}</span>
                    </span>
                    <span dir="ltr" className="text-xs text-[var(--ph-text-subtle)]">
                      @Chahine00
                    </span>
                  </a>

                  <div className="border-t border-[var(--ph-border)] pt-2 px-2 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-[var(--ph-text-muted)]">
                        {t('common.switchLanguage')}
                      </span>
                      <div
                        translate="no"
                        className="notranslate inline-flex rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] p-0.5"
                      >
                        {LOCALE_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            translate="no"
                            dir={opt.dir}
                            onClick={() => setLocale(opt.value)}
                            className={`notranslate min-w-[28px] text-center rounded-[var(--ph-radius-badge)] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                              locale === opt.value
                                ? 'bg-[var(--ph-primary)] text-white'
                                : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={toggleTheme}
                      className="w-full flex items-center justify-between rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ph-text)] transition-colors hover:border-[var(--ph-border-strong)] cursor-pointer"
                    >
                      <span>{theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}</span>
                      {theme === 'dark' ? (
                        <IconSun className="h-3.5 w-3.5 text-[var(--ph-text-muted)]" />
                      ) : (
                        <IconMoon className="h-3.5 w-3.5 text-[var(--ph-text-muted)]" />
                      )}
                    </button>
                  </div>

                  <div className="border-t border-[var(--ph-border)] pt-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onLogout();
                      }}
                      className="w-full flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm text-[var(--ph-danger)] transition-colors hover:bg-[var(--ph-danger-soft)] cursor-pointer"
                    >
                      <IconLogout className="h-4 w-4 shrink-0" />
                      <span>{t('common.signOut')}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      {/* Main content area with calm GPU enter animation */}
      <main
        key={activeRoute}
        className="flex-1 mx-auto w-full max-w-7xl px-3.5 sm:px-6 py-5 sm:py-8 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-12 ph-view-enter"
      >
        {children}
      </main>

      <footer className="hidden md:block border-t border-[var(--ph-border)]/70 py-3 px-6">
        <div className="mx-auto max-w-7xl flex items-center justify-between gap-4 text-xs text-[var(--ph-text-subtle)]">
          <span>Pharma-Helper</span>
          <div className="flex items-center gap-4">
            <a
              href="https://t.me/Chahine00"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors"
            >
              <Send className="h-3.5 w-3.5" />
              <span dir="ltr">@Chahine00</span>
            </a>
            <button
              type="button"
              onClick={() => setContactOpen(true)}
              className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors cursor-pointer"
            >
              <LifeBuoy className="h-3.5 w-3.5" />
              <span>{t('landingPreview.contactLabel')}</span>
            </button>
          </div>
        </div>
      </footer>

      {/* Mobile bottom tab navigation (4 primary destinations + Plus menu) */}
      <div ref={moreRef} className="md:hidden">
        {moreOpen ? (
          <div
            role="menu"
            aria-label={t('nav.moreTitle')}
            className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] end-3 z-40 w-60 rounded-[var(--ph-radius-card)] border border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] p-2 shadow-xl space-y-1"
          >
            {(
              [
                { id: 'practice' as AppRoute, label: t('nav.practice'), icon: IconPractice },
                { id: 'analytics' as AppRoute, label: t('nav.analytics'), icon: IconAnalytics },
                { id: 'library' as AppRoute, label: t('nav.library'), icon: IconLibrary },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    onNavigate(item.id);
                  }}
                  className={`w-full min-h-[40px] flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] font-medium'
                      : 'text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMoreOpen(false);
                setContactOpen(true);
              }}
              className="w-full min-h-[40px] flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm text-[var(--ph-text-muted)] transition-colors hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)] cursor-pointer"
            >
              <LifeBuoy className="h-4 w-4 shrink-0" />
              <span>{t('nav.contact')}</span>
            </button>

            {canAccessStaffConsole ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  onNavigate('admin');
                }}
                className={`w-full min-h-[40px] flex items-center gap-2.5 rounded-[var(--ph-radius-control)] px-2.5 py-2 text-start text-sm transition-colors cursor-pointer ${
                  activeRoute === 'admin'
                    ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] font-medium'
                    : 'text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface)] hover:text-[var(--ph-text)]'
                }`}
              >
                <IconAdmin className="h-4 w-4 shrink-0" />
                <span>{user.role === 'admin' ? t('nav.admin') : t('nav.moderator')}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        <nav
          aria-label="Mobile navigation"
          className="fixed bottom-0 inset-x-0 z-30 border-t border-[var(--ph-border)] ph-header-glass pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-5 h-16 px-1">
            {(
              [
                { id: 'home' as AppRoute, label: t('nav.home'), icon: IconHome },
                { id: 'revise' as AppRoute, label: t('nav.revise'), icon: IconRevise },
                { id: 'studio' as AppRoute, label: t('nav.studio'), icon: Sparkles },
                { id: 'exams' as AppRoute, label: t('nav.exams'), icon: IconExams },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onNavigate(item.id);
                  }}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative flex flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors cursor-pointer active:scale-[0.96] ${
                    isActive ? 'text-[var(--ph-primary-text)]' : 'text-[var(--ph-text-muted)]'
                  }`}
                >
                  {isActive ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 inset-x-3 h-0.5 rounded-full bg-[var(--ph-primary)]"
                    />
                  ) : null}
                  <Icon className="h-4.5 w-4.5 shrink-0" />
                  <span className="truncate max-w-[68px]">{item.label}</span>
                </button>
              );
            })}

            {(() => {
              const isMoreRouteActive =
                activeRoute === 'practice' ||
                activeRoute === 'analytics' ||
                activeRoute === 'library' ||
                activeRoute === 'admin';
              return (
                <button
                  type="button"
                  onClick={() => setMoreOpen((prev) => !prev)}
                  aria-expanded={moreOpen}
                  aria-haspopup="menu"
                  className={`relative flex flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors cursor-pointer active:scale-[0.96] ${
                    moreOpen || isMoreRouteActive
                      ? 'text-[var(--ph-primary-text)]'
                      : 'text-[var(--ph-text-muted)]'
                  }`}
                >
                  {isMoreRouteActive ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 inset-x-3 h-0.5 rounded-full bg-[var(--ph-primary)]"
                    />
                  ) : null}
                  <MoreHorizontal className="h-4.5 w-4.5 shrink-0" />
                  <span className="truncate max-w-[68px]">{t('common.more')}</span>
                </button>
              );
            })()}
          </div>
        </nav>
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        modules={modules}
        canAccessStaffConsole={canAccessStaffConsole}
        isAdmin={user.role === 'admin'}
        onNavigate={onNavigate}
        onOpenPracticeTarget={onOpenPracticeTarget}
      />

      <ContactSupportModal
        open={contactOpen}
        onOpenChange={setContactOpen}
        user={user}
      />
    </div>
  );
}

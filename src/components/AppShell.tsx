import React from 'react';
import {
  BookOpen,
  GraduationCap,
  Home,
  Languages,
  LogOut,
  Moon,
  RotateCcw,
  Shield,
  Sun,
  User,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import { useTheme } from './ThemeProvider';
import { type ApiUser } from '../lib/api';

export type AppRoute = 'home' | 'practice' | 'revise' | 'library' | 'me' | 'admin';

interface AppShellProps {
  user: ApiUser;
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export function AppShell({
  user,
  activeRoute,
  onNavigate,
  onLogout,
  children,
}: AppShellProps) {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [iconSpinning, setIconSpinning] = React.useState(false);

  function handleBrandClick() {
    setIconSpinning(false);
    requestAnimationFrame(() => setIconSpinning(true));
    onNavigate('home');
  }

  const canAccessStaffConsole = user.role === 'admin' || user.role === 'moderator';

  const navItems: Array<{ id: AppRoute; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'home', label: t('nav.home'), icon: Home },
    { id: 'practice', label: t('nav.practice'), icon: GraduationCap },
    { id: 'revise', label: t('nav.revise'), icon: RotateCcw },
    { id: 'library', label: t('nav.library'), icon: BookOpen },
    { id: 'me', label: t('nav.me'), icon: User },
  ];

  const allDesktopNav = canAccessStaffConsole
    ? [
        ...navItems,
        {
          id: 'admin' as AppRoute,
          label: user.role === 'admin' ? t('nav.admin') : t('nav.moderator'),
          icon: Shield,
        },
      ]
    : navItems;

  return (
    <div className="min-h-screen bg-[var(--ph-bg)] text-[var(--ph-text)] flex flex-col">
      {/* Top Bar Contract: Zone 1 Brand — Zone 2 Nav Links — Zone 3 Primary Action */}
      <header className="sticky top-0 z-30 border-b border-[var(--ph-border)] bg-[var(--ph-surface)]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={handleBrandClick}
            className="group flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--ph-primary)] rounded-md"
          >
            <BrandMark
              onAnimationEnd={() => setIconSpinning(false)}
              className={`w-7 h-7 shrink-0 transition-transform duration-200 ease-out group-hover:scale-105 group-active:scale-90 ${
                iconSpinning ? 'animate-[ph-header-icon-click_450ms_cubic-bezier(0.22,1,0.36,1)]' : ''
              }`}
            />
            <span className="text-base font-bold tracking-tight whitespace-nowrap shrink-0">
              {t('brand.name')}
            </span>
          </button>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {allDesktopNav.map((item) => {
              const isActive = activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'border-[var(--ph-primary)] text-[var(--ph-primary)] font-semibold'
                      : 'border-transparent text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <Button variant="outline" size="sm" onClick={onLogout}>
              <LogOut className="w-4 h-4" />
              <span>{t('common.signOut')}</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Workspace utility bar for identity context, FR/AR switch, and Light/Dark switch */}
      <div className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--ph-text-muted)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--ph-text)]">{user.fullName}</span>
            <span aria-hidden="true">·</span>
            <span>@{user.username}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{t('auth.yearOption', { year: user.studyYear })}</span>
            <span aria-hidden="true">·</span>
            <span className="capitalize">{user.role}</span>
            {canAccessStaffConsole ? (
              <>
                <span aria-hidden="true" className="md:hidden">·</span>
                <button
                  type="button"
                  onClick={() => onNavigate('admin')}
                  className="md:hidden underline text-[var(--ph-primary)] font-medium cursor-pointer"
                >
                  {user.role === 'admin' ? t('nav.admin') : t('nav.moderator')}
                </button>
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLocale(locale === 'fr' ? 'ar' : 'fr')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>{locale === 'fr' ? t('common.languageAr') : t('common.languageFr')}</span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main content area */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 py-6 pb-24 md:pb-10">
        {children}
      </main>

      {/* Mobile bottom tab navigation (56px height, <7% of 844px mobile viewport) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 border-t border-[var(--ph-border)] bg-[var(--ph-surface)] grid grid-cols-5"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeRoute === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                isActive ? 'text-[var(--ph-primary)]' : 'text-[var(--ph-text-muted)]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate max-w-[68px]">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

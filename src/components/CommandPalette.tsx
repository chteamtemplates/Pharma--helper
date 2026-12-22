import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { type ModuleItem } from '../lib/api';
import { getChapterDisplayTitle, getModuleDisplayTitle } from '../lib/curriculumDisplay';
import {
  getModuleIcon,
  IconAdmin,
  IconAnalytics,
  IconArrowRight,
  IconExams,
  IconHome,
  IconLibrary,
  IconPractice,
  IconProfile,
  IconRevise,
  IconSearch,
  IconX,
  type DuotoneIconProps,
} from './icons/DuotoneIcons';
import { type AppRoute } from './AppShell';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modules: ModuleItem[];
  canAccessStaffConsole: boolean;
  isAdmin: boolean;
  onNavigate: (route: AppRoute) => void;
  onOpenPracticeTarget: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) => void;
}

interface CommandItem {
  id: string;
  group: 'modes' | 'modules' | 'chapters';
  title: string;
  subtitle?: string;
  icon: React.ComponentType<DuotoneIconProps>;
  searchText: string;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  modules,
  canAccessStaffConsole,
  isAdmin,
  onNavigate,
  onOpenPracticeTarget,
}: CommandPaletteProps) {
  const { locale, dir, t } = useI18n();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const modeItems: CommandItem[] = [
      {
        id: 'mode-home',
        group: 'modes',
        title: t('nav.home'),
        icon: IconHome,
        searchText: `${t('nav.home')} home accueil الرئيسية`,
        onSelect: () => onNavigate('home'),
      },
      {
        id: 'mode-practice',
        group: 'modes',
        title: t('nav.practice'),
        icon: IconPractice,
        searchText: `${t('nav.practice')} practice qcm qcs qroc pratiquer تدريب`,
        onSelect: () => onNavigate('practice'),
      },
      {
        id: 'mode-exams',
        group: 'modes',
        title: t('nav.exams'),
        icon: IconExams,
        searchText: `${t('nav.exams')} exams examens mock امتحانات`,
        onSelect: () => onNavigate('exams'),
      },
      {
        id: 'mode-revise',
        group: 'modes',
        title: t('nav.revise'),
        icon: IconRevise,
        searchText: `${t('nav.revise')} revise flashcards fsrs reviser مراجعة`,
        onSelect: () => onNavigate('revise'),
      },
      {
        id: 'mode-analytics',
        group: 'modes',
        title: t('nav.analytics'),
        icon: IconAnalytics,
        searchText: `${t('nav.analytics')} analytics analytique stats تحليل`,
        onSelect: () => onNavigate('analytics'),
      },
      {
        id: 'mode-library',
        group: 'modes',
        title: t('nav.library'),
        icon: IconLibrary,
        searchText: `${t('nav.library')} library drive pdf bibliotheque مكتبة`,
        onSelect: () => onNavigate('library'),
      },
      {
        id: 'mode-me',
        group: 'modes',
        title: t('nav.me'),
        icon: IconProfile,
        searchText: `${t('nav.me')} profile settings profil حساب`,
        onSelect: () => onNavigate('me'),
      },
    ];

    if (canAccessStaffConsole) {
      modeItems.push({
        id: 'mode-admin',
        group: 'modes',
        title: isAdmin ? t('nav.admin') : t('nav.moderator'),
        icon: IconAdmin,
        searchText: `${t('nav.admin')} ${t('nav.moderator')} admin moderation إدارة`,
        onSelect: () => onNavigate('admin'),
      });
    }

    const moduleItems: CommandItem[] = [];
    const chapterItems: CommandItem[] = [];

    for (const mod of modules) {
      const title = getModuleDisplayTitle(mod, locale);
      const Icon = getModuleIcon(
        `${mod.officialCode ?? ''} ${mod.code ?? ''} ${mod.titleFr ?? ''} ${mod.titleAr ?? ''}`
      );
      const yearLabel = t('home.yearBadge', { year: mod.studyYear });
      moduleItems.push({
        id: `mod-${mod.id}`,
        group: 'modules',
        title,
        subtitle: `${mod.officialCode ?? mod.code} · ${yearLabel}`,
        icon: Icon,
        searchText: `${title} ${mod.titleFr} ${mod.titleAr} ${mod.code} ${mod.officialCode ?? ''}`,
        onSelect: () =>
          onOpenPracticeTarget({
            studyYear: mod.studyYear,
            moduleId: mod.id,
            chapterId: null,
            filter: 'all',
          }),
      });

      for (const chap of mod.chapters) {
        const chapTitle = getChapterDisplayTitle(chap, locale);
        chapterItems.push({
          id: `chap-${chap.id}`,
          group: 'chapters',
          title: chapTitle,
          subtitle: `${title} · ${yearLabel}`,
          icon: Icon,
          searchText: `${chapTitle} ${chap.titleFr} ${chap.titleAr} ${title}`,
          onSelect: () =>
            onOpenPracticeTarget({
              studyYear: mod.studyYear,
              moduleId: mod.id,
              chapterId: chap.id,
              filter: 'all',
            }),
        });
      }
    }

    return [...modeItems, ...moduleItems, ...chapterItems];
  }, [canAccessStaffConsole, isAdmin, locale, modules, onNavigate, onOpenPracticeTarget, t]);

  const filtered = useMemo(() => {
    const q = query
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (!q) {
      const modes = allItems.filter((i) => i.group === 'modes');
      const mods = allItems.filter((i) => i.group === 'modules').slice(0, 8);
      return [...modes, ...mods];
    }
    return allItems
      .filter((item) =>
        item.searchText
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .includes(q)
      )
      .slice(0, 20);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onOpenChange(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        const item = filtered[activeIndex];
        onOpenChange(false);
        item.onSelect();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, filtered, onOpenChange, open]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector(`[data-cmd-index="${activeIndex}"]`);
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  if (!open) return null;

  const grouped = (['modes', 'modules', 'chapters'] as const)
    .map((group) => ({
      group,
      label:
        group === 'modes'
          ? t('command.modesGroup')
          : group === 'modules'
            ? t('command.modulesGroup')
            : t('command.chaptersGroup'),
      items: filtered
        .map((item, idx) => ({ item, idx }))
        .filter((entry) => entry.item.group === group),
    }))
    .filter((g) => g.items.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={t('command.title')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-[var(--ph-radius-card)] border border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--ph-border)] px-4 py-3">
          <IconSearch className="h-4.5 w-4.5 shrink-0 text-[var(--ph-text-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('command.placeholder')}
            className="w-full bg-transparent text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label={t('common.close')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ph-radius-badge)] text-[var(--ph-text-muted)] transition-colors hover:bg-[var(--ph-primary-soft)] hover:text-[var(--ph-text)] cursor-pointer"
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>

        <div ref={listRef} className="max-h-[55vh] overflow-y-auto p-2 space-y-3">
          {grouped.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('command.empty', { query })}
            </p>
          ) : (
            grouped.map(({ group, label, items }) => (
              <div key={group} className="space-y-1">
                <p className="px-2.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ph-text-subtle)]">
                  {label}
                </p>
                {items.map(({ item, idx }) => {
                  const Icon = item.icon;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-cmd-index={idx}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        onOpenChange(false);
                        item.onSelect();
                      }}
                      className={`w-full flex items-center justify-between gap-3 rounded-[var(--ph-radius-control)] px-3 py-2 text-start transition-colors duration-150 cursor-pointer ${
                        isActive
                          ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-text)] border border-[var(--ph-primary-border)]'
                          : 'border border-transparent text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface)]'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ph-radius-badge)] ${
                            isActive
                              ? 'text-[var(--ph-primary-text)]'
                              : 'text-[var(--ph-text-muted)]'
                          }`}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-[var(--ph-text)]">
                            {item.title}
                          </span>
                          {item.subtitle ? (
                            <span className="block truncate text-xs text-[var(--ph-text-subtle)]">
                              {item.subtitle}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <IconArrowRight
                        className={`h-3.5 w-3.5 shrink-0 transition-opacity ${
                          isActive ? 'opacity-90 text-[var(--ph-primary-text)]' : 'opacity-0'
                        } ${dir === 'rtl' ? 'rotate-180' : ''}`}
                      />
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ph-border)] bg-[var(--ph-surface)] px-4 py-2 text-[11px] text-[var(--ph-text-subtle)]">
          <span>{t('command.hint')}</span>
          <span translate="no" className="notranslate ph-kbd">
            Ctrl+K
          </span>
        </div>
      </div>
    </div>
  );
}

import type { ChapterItem, ModuleItem, SemesterStatus } from './api';

export interface FlattenedChapterOption {
  id: string;
  titleFr: string;
  titleAr: string;
  summaryFr?: string;
  summaryAr?: string;
  slug: string;
  isSubchapter: boolean;
  parentChapterId: string | null;
  label: string;
}

export function resolveModuleSemesterStatus(
  mod: Pick<ModuleItem, 'semesterStatus' | 'semester'>
): SemesterStatus {
  if (
    mod.semesterStatus === 's1' ||
    mod.semesterStatus === 's2' ||
    mod.semesterStatus === 'annual' ||
    mod.semesterStatus === 'unconfirmed'
  ) {
    return mod.semesterStatus;
  }
  return mod.semester === 2 ? 's2' : mod.semester === 1 ? 's1' : 'unconfirmed';
}

export function matchesModuleSemesterFilter(
  mod: Pick<ModuleItem, 'semesterStatus' | 'semester'>,
  filterValue: 'all' | '1' | '2' | SemesterStatus
): boolean {
  if (filterValue === 'all') return true;
  const status = resolveModuleSemesterStatus(mod);
  if (filterValue === '1') return status === 's1' || status === 'annual';
  if (filterValue === '2') return status === 's2' || status === 'annual';
  return status === filterValue;
}

export function formatModuleSemesterLabel(
  mod: Pick<ModuleItem, 'semesterStatus' | 'semester'>,
  t: (key: string) => string
): string {
  const status = resolveModuleSemesterStatus(mod);
  if (status === 's1') return `${t('common.semester')} 1`;
  if (status === 's2') return `${t('common.semester')} 2`;
  if (status === 'annual') return t('common.semesterAnnual');
  return t('common.semesterUnconfirmed');
}

export function getModuleDisplayTitle(
  mod: Pick<ModuleItem, 'titleFr' | 'titleAr' | 'officialName' | 'code'>,
  locale: 'fr' | 'ar' | 'en'
): string {
  if (locale === 'ar') {
    return mod.titleAr || mod.officialName || mod.titleFr || mod.code;
  }
  return mod.titleFr || mod.officialName || mod.titleAr || mod.code;
}

export function getModuleSecondaryTitle(
  mod: Pick<ModuleItem, 'titleFr' | 'titleAr' | 'officialName'>,
  locale: 'fr' | 'ar' | 'en'
): string {
  const primary =
    locale === 'ar'
      ? mod.titleAr || mod.officialName || mod.titleFr
      : mod.titleFr || mod.officialName || mod.titleAr;
  const secondary = locale === 'ar' ? mod.titleFr : mod.titleAr;
  if (!secondary || secondary === primary) return '';
  return secondary;
}

export function hasMissingLocalizedTitle(
  item: { titleFr?: string | null; titleAr?: string | null },
  locale: 'fr' | 'ar' | 'en'
): boolean {
  return locale === 'ar' ? !item.titleAr?.trim() : !item.titleFr?.trim();
}

export function getChapterDisplayTitle(
  chap: Pick<ChapterItem, 'titleFr' | 'titleAr' | 'slug'>,
  locale: 'fr' | 'ar' | 'en'
): string {
  if (locale === 'ar') {
    return chap.titleAr || chap.titleFr || chap.slug;
  }
  return chap.titleFr || chap.titleAr || chap.slug;
}

export function flattenModuleChapters(
  mod: Pick<ModuleItem, 'chapters'> | null | undefined,
  locale: 'fr' | 'ar' | 'en'
): FlattenedChapterOption[] {
  if (!mod || !Array.isArray(mod.chapters)) return [];
  const result: FlattenedChapterOption[] = [];

  const visit = (chap: ChapterItem, parentId: string | null, depth: number) => {
    const title = getChapterDisplayTitle(chap, locale);
    const prefix = depth > 0 ? `${'↳ '.repeat(depth)}` : '';
    result.push({
      id: chap.id,
      titleFr: chap.titleFr,
      titleAr: chap.titleAr,
      summaryFr: chap.summaryFr,
      summaryAr: chap.summaryAr,
      slug: chap.slug,
      isSubchapter: depth > 0,
      parentChapterId: parentId,
      label: `${prefix}${title}`,
    });
    const subs = Array.isArray(chap.subchapters) ? chap.subchapters : [];
    for (const sub of subs) {
      visit(sub, chap.id, depth + 1);
    }
  };

  for (const chap of mod.chapters) {
    visit(chap, null, 0);
  }
  return result;
}

const INTERNAL_CURATION_NOTE_RE =
  /(?:fixed casing|extracted raw chapters|curated chapters|drive files preserved|reconcil|auto-reconcil|promo\s*\d+\s*preserved|^\s*\d+\s+(?:extracted|raw)\b)/i;

export function filterStudentFacingCurriculumNote(text: string | null | undefined): string {
  const clean = (text ?? '').trim();
  if (!clean) return '';
  if (INTERNAL_CURATION_NOTE_RE.test(clean)) return '';
  return clean;
}


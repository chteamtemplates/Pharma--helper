import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  formatAccuracyBadge,
  formatErrorCount,
  formatExamCount,
  formatHoursLabel,
  formatLectureCount,
  formatLinkedExamQcmButton,
  formatModuleQcmButton,
  formatResourceFormatLabel,
  formatShortErrorCount,
  formatSizeMb,
  formatTdTpCount,
  formatViewedProgress,
  formatYearHeaderLabel,
  formatYearOrdinal,
  localizeModuleName,
  localizeResourceStatus,
  localizeResourceType,
  localizeSemester,
  localizeSessionType,
} from './i18nFormat';

type FlatCatalog = Record<string, string>;

function loadCatalog(locale: 'fr' | 'en' | 'ar'): FlatCatalog {
  const filePath = path.resolve(process.cwd(), 'src/i18n/messages', `${locale}.json`);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  const out: FlatCatalog = {};

  function walk(node: unknown, prefix: string) {
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, prefix ? `${prefix}.${k}` : k);
      }
      return;
    }
    assert.equal(typeof node, 'string', `Non-string translation value at ${locale}.${prefix}`);
    out[prefix] = node as string;
  }

  walk(parsed, '');
  return out;
}

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

const ALLOW_IDENTICAL_FR_EN_PREFIXES = ['brand.'];
const ALLOW_IDENTICAL_FR_EN_KEYS = new Set([
  'common.languageFr',
  'common.languageEn',
  'common.languageAr',
  'common.module',
  'common.session',
  'common.total',
  'common.type',
  'common.options',
  'common.description',
  'common.action',
  'common.actions',
  'common.export',
  'common.import',
  'common.navigation',
  'common.documents',
  'common.admin',
  'common.error',
  'common.minutes',
  'common.format',
  'common.score',
  'common.coefficient',
  'revisionHub.title',
  'revisionHub.flashcardsSrs',
  'revisionHub.coefLabel',
  'revisionHub.chapterShort',
  'revisionAdmin.moduleLabel',
  'revisionAdmin.formatLabel',
  'revisionAdmin.coefficientLabel',
  'revisionAdmin.syncTotal',
]);

test('i18n catalogs have exact 3-locale key parity (fr === en === ar)', () => {
  const fr = loadCatalog('fr');
  const en = loadCatalog('en');
  const ar = loadCatalog('ar');

  const frKeys = Object.keys(fr).sort();
  const enKeys = Object.keys(en).sort();
  const arKeys = Object.keys(ar).sort();

  const enMissing = frKeys.filter((k) => !(k in en));
  const enExtra = enKeys.filter((k) => !(k in fr));
  const arMissing = frKeys.filter((k) => !(k in ar));
  const arExtra = arKeys.filter((k) => !(k in fr));

  assert.deepEqual(enMissing, [], `en.json missing keys: ${enMissing.slice(0, 10).join(', ')}`);
  assert.deepEqual(enExtra, [], `en.json extra keys: ${enExtra.slice(0, 10).join(', ')}`);
  assert.deepEqual(arMissing, [], `ar.json missing keys: ${arMissing.slice(0, 10).join(', ')}`);
  assert.deepEqual(arExtra, [], `ar.json extra keys: ${arExtra.slice(0, 10).join(', ')}`);
  assert.equal(frKeys.length, enKeys.length);
  assert.equal(frKeys.length, arKeys.length);
});

test('i18n catalogs contain no empty strings or placeholder stubs', () => {
  for (const locale of ['fr', 'en', 'ar'] as const) {
    const cat = loadCatalog(locale);
    for (const [key, value] of Object.entries(cat)) {
      assert.ok(value.trim().length > 0, `${locale}.${key} is empty`);
      assert.ok(
        !/^\s*(TODO|TBD|FIXME|\?\?\?)\s*$/i.test(value),
        `${locale}.${key} has stub value "${value}"`
      );
    }
  }
});

test('i18n catalogs keep matching {placeholder} tokens across fr, en, and ar', () => {
  const fr = loadCatalog('fr');
  const en = loadCatalog('en');
  const ar = loadCatalog('ar');

  for (const key of Object.keys(fr)) {
    const pFr = extractPlaceholders(fr[key]);
    const pEn = extractPlaceholders(en[key]);
    const pAr = extractPlaceholders(ar[key]);

    assert.deepEqual(pEn, pFr, `Placeholder mismatch in en.${key}: ${pEn} vs ${pFr}`);
    assert.deepEqual(pAr, pFr, `Placeholder mismatch in ar.${key}: ${pAr} vs ${pFr}`);
  }
});

test('revisionHub and revisionAdmin keys differ properly across fr, en, and ar', () => {
  const fr = loadCatalog('fr');
  const en = loadCatalog('en');
  const ar = loadCatalog('ar');

  const revisionKeys = Object.keys(fr).filter(
    (k) => k.startsWith('revisionHub.') || k.startsWith('revisionAdmin.')
  );
  assert.ok(revisionKeys.length >= 100, 'Expected comprehensive revisionHub/revisionAdmin keys');

  for (const key of revisionKeys) {
    if (
      ALLOW_IDENTICAL_FR_EN_KEYS.has(key) ||
      ALLOW_IDENTICAL_FR_EN_PREFIXES.some((p) => key.startsWith(p))
    ) {
      continue;
    }
    const valFr = fr[key];
    const valEn = en[key];
    const valAr = ar[key];
    // Skip short URL placeholders / pure acronyms like Scan or PDF
    if (/^https?:\/\//.test(valFr) || valFr === 'Scan' || valFr === 'PDF') {
      continue;
    }
    assert.notEqual(
      valEn,
      valFr,
      `Expected en.${key} to be translated from fr ("${valFr}")`
    );
    assert.notEqual(
      valAr,
      valFr,
      `Expected ar.${key} to be translated from fr ("${valFr}")`
    );
    assert.match(
      valAr,
      /[\u0600-\u06FF]/,
      `Expected ar.${key} to contain Arabic script ("${valAr}")`
    );
  }
});

test('i18nFormat localizes raw backend enums across fr, en, and ar', () => {
  assert.equal(localizeSemester('annual', 'fr'), 'Annuel');
  assert.equal(localizeSemester('annual', 'en'), 'Annual');
  assert.equal(localizeSemester('annual', 'ar'), 'سنوي');
  assert.equal(localizeSemester('all', 'fr'), 'Tous');
  assert.equal(localizeSemester('all', 'en'), 'All');
  assert.equal(localizeSemester('all', 'ar'), 'الكل');
  assert.equal(localizeSemester('S1', 'ar'), 'السداسي 1');

  assert.equal(localizeResourceType('cours', 'fr'), 'Cours');
  assert.equal(localizeResourceType('cours', 'en'), 'Lecture');
  assert.equal(localizeResourceType('cours', 'ar'), 'محاضرة');
  assert.equal(localizeResourceType('exam', 'en'), 'Exam');
  assert.equal(localizeResourceType('qcm_bank', 'en'), 'MCQ Bank');

  assert.equal(localizeSessionType('rattrapage', 'fr'), 'Rattrapage');
  assert.equal(localizeSessionType('rattrapage', 'en'), 'Resit');
  assert.equal(localizeSessionType('rattrapage', 'ar'), 'الاستدراكية');
  assert.equal(localizeSessionType('normale', 'en'), 'Regular');

  assert.equal(localizeResourceStatus('done', 'fr'), 'Vu');
  assert.equal(localizeResourceStatus('done', 'en'), 'Viewed');
  assert.equal(localizeResourceStatus('done', 'ar'), 'مُطالَع');

  assert.equal(formatResourceFormatLabel('other', 'en'), 'FILE');
  assert.equal(formatResourceFormatLabel('pdf', 'en'), 'PDF');
  assert.equal(formatSizeMb(2.4, 'fr'), '2.4 Mo');
  assert.equal(formatSizeMb(2.4, 'en'), '2.4 MB');
  assert.equal(formatSizeMb(2.4, 'ar'), '2.4 م.ب');
});

test('i18nFormat handles Pharmacy module names and pluralized counts', () => {
  assert.equal(localizeModuleName('Biophysique', 'الفيزياء الحيوية', 'fr'), 'Biophysique');
  assert.equal(localizeModuleName('Biophysique', 'الفيزياء الحيوية', 'en'), 'Biophysics');
  assert.equal(localizeModuleName('Biophysique', 'الفيزياء الحيوية', 'ar'), 'الفيزياء الحيوية');
  assert.equal(
    localizeModuleName('Chimie analytique', null, 'en'),
    'Analytical Chemistry'
  );
  // Unknown custom module keeps its fallback gracefully
  assert.equal(localizeModuleName('Module Custom', 'مادة مخصصة', 'ar'), 'مادة مخصصة');

  assert.equal(formatYearOrdinal(1, 'fr'), '1re');
  assert.equal(formatYearOrdinal(2, 'en'), '2nd');
  assert.equal(formatYearOrdinal(3, 'en'), '3rd');
  assert.equal(formatYearHeaderLabel(2, 'en'), '2nd year');
  assert.equal(formatYearHeaderLabel(2, 'ar'), 'السنة 2');

  assert.equal(formatLectureCount(1, 'en'), '1 lecture');
  assert.equal(formatLectureCount(17, 'en'), '17 lectures');
  assert.equal(formatLectureCount(2, 'ar'), 'محاضرتان');

  assert.equal(formatTdTpCount(1, 'en'), '1 tutorial / lab');
  assert.equal(formatTdTpCount(3, 'fr'), '3 TD/TP');

  assert.equal(formatExamCount(1, 'fr'), '1 examen');
  assert.equal(formatExamCount(9, 'en'), '9 exams');
  assert.equal(formatExamCount(2, 'ar'), 'امتحانان');

  assert.equal(formatErrorCount(1, 'fr'), '1 erreur à revoir');
  assert.equal(formatErrorCount(4, 'en'), '4 errors to review');
  assert.equal(formatShortErrorCount(1, 'en'), '1 error');
  assert.equal(formatViewedProgress(0, 29, 'en'), '0 / 29 viewed');
  assert.equal(formatAccuracyBadge(null, 'en'), 'Not attempted yet');
  assert.equal(formatAccuracyBadge(null, 'ar'), 'لا توجد محاولات بعد');
  assert.equal(formatAccuracyBadge(82, 'ar'), '82% نجاح');
  assert.equal(formatHoursLabel('cours', 30, 'en'), '30h lectures');
  assert.equal(formatModuleQcmButton(12, 'en'), 'Lecture MCQs (12)');
  assert.equal(formatLinkedExamQcmButton(20, 'en'), 'Exam mode (20)');
});

test('studioPhase4 and landingPreview namespaces exist across fr, en, and ar', () => {
  const fr = loadCatalog('fr');
  const en = loadCatalog('en');
  const ar = loadCatalog('ar');

  const phase4Keys = Object.keys(fr).filter(
    (k) => k.startsWith('studioPhase4.') || k.startsWith('landingPreview.')
  );
  assert.ok(phase4Keys.length >= 25, 'Expected studioPhase4 and landingPreview keys');

  for (const key of phase4Keys) {
    assert.ok(en[key]?.trim().length > 0, `Missing en.${key}`);
    assert.ok(ar[key]?.trim().length > 0, `Missing ar.${key}`);
  }
});

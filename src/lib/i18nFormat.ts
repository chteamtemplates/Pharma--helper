import type { Locale } from '../i18n/I18nContext';

/**
 * Localizes raw backend semester enum values so keys like `annual` never leak into UI.
 */
export function localizeSemester(
  semester: string | null | undefined,
  locale: Locale
): string {
  const val = String(semester ?? '').trim().toLowerCase();
  if (val === 'all' || val === 'tous') {
    return locale === 'ar' ? 'الكل' : locale === 'en' ? 'All' : 'Tous';
  }
  if (val === 'annual' || val === 'annuel') {
    return locale === 'ar' ? 'سنوي' : locale === 'en' ? 'Annual' : 'Annuel';
  }
  if (val === 's1' || val === '1') {
    return locale === 'ar' ? 'السداسي 1' : 'S1';
  }
  if (val === 's2' || val === '2') {
    return locale === 'ar' ? 'السداسي 2' : 'S2';
  }
  return locale === 'ar' ? 'سنوي' : locale === 'en' ? 'Annual' : 'Annuel';
}

export function localizeResourceType(
  type: string | null | undefined,
  locale: Locale
): string {
  const val = String(type ?? '').trim().toLowerCase();
  switch (val) {
    case 'cours':
      return locale === 'ar' ? 'محاضرة' : locale === 'en' ? 'Lecture' : 'Cours';
    case 'td':
      return locale === 'ar' ? 'أعمال موجهة' : locale === 'en' ? 'Tutorial (TD)' : 'TD';
    case 'tp':
      return locale === 'ar' ? 'أعمال تطبيقية' : locale === 'en' ? 'Lab (TP)' : 'TP';
    case 'exam':
      return locale === 'ar' ? 'امتحان' : locale === 'en' ? 'Exam' : 'Examen';
    case 'qcm_bank':
      return locale === 'ar' ? 'بنك أسئلة MCQ' : locale === 'en' ? 'MCQ Bank' : 'Banque QCM';
    default:
      return locale === 'ar' ? 'مورد' : locale === 'en' ? 'Resource' : 'Ressource';
  }
}

export function localizeSessionType(
  session: string | null | undefined,
  locale: Locale
): string {
  const val = String(session ?? '').trim().toLowerCase();
  if (val === 'rattrapage') {
    return locale === 'ar' ? 'الاستدراكية' : locale === 'en' ? 'Resit' : 'Rattrapage';
  }
  return locale === 'ar' ? 'العادية' : locale === 'en' ? 'Regular' : 'Normale';
}

export function localizeResourceStatus(
  status: string | null | undefined,
  locale: Locale
): string {
  const val = String(status ?? '').trim().toLowerCase();
  if (val === 'done') {
    return locale === 'ar' ? 'مُطالَع' : locale === 'en' ? 'Viewed' : 'Vu';
  }
  return locale === 'ar' ? 'قيد الانتظار' : locale === 'en' ? 'To view' : 'À voir';
}

export function formatYearOrdinal(year: number, locale: Locale): string {
  if (locale === 'ar') {
    return `السنة ${year}`;
  }
  if (locale === 'en') {
    if (year === 1) return '1st';
    if (year === 2) return '2nd';
    if (year === 3) return '3rd';
    return `${year}th`;
  }
  return year === 1 ? '1re' : `${year}e`;
}

export function formatYearHeaderLabel(year: number, locale: Locale): string {
  if (locale === 'ar') {
    return `السنة ${year}`;
  }
  if (locale === 'en') {
    return `${formatYearOrdinal(year, 'en')} year`;
  }
  return `${formatYearOrdinal(year, 'fr')} année`;
}

export function formatLectureCount(count: number, locale: Locale): string {
  if (locale === 'ar') {
    if (count === 0) return '0 محاضرة';
    if (count === 1) return 'محاضرة واحدة';
    if (count === 2) return 'محاضرتان';
    if (count >= 3 && count <= 10) return `${count} محاضرات`;
    return `${count} محاضرة`;
  }
  if (locale === 'en') {
    return count === 1 ? '1 lecture' : `${count} lectures`;
  }
  return `${count} cours`;
}

export function formatTdTpCount(count: number, locale: Locale): string {
  if (locale === 'ar') {
    if (count === 0) return '0 أعمال موجهة / تطبيقية';
    if (count === 1) return 'عمل موجه / تطبيقي واحد';
    return `${count} أعمال موجهة / تطبيقية`;
  }
  if (locale === 'en') {
    return count === 1 ? '1 tutorial / lab' : `${count} tutorials / labs`;
  }
  return `${count} TD/TP`;
}

export function formatExamCount(count: number, locale: Locale): string {
  if (locale === 'ar') {
    if (count === 0) return '0 امتحان';
    if (count === 1) return 'امتحان واحد';
    if (count === 2) return 'امتحانان';
    if (count >= 3 && count <= 10) return `${count} امتحانات`;
    return `${count} امتحانًا`;
  }
  if (locale === 'en') {
    return count === 1 ? '1 exam' : `${count} exams`;
  }
  return count === 1 ? '1 examen' : `${count} examens`;
}

export function formatErrorCount(count: number, locale: Locale): string {
  if (locale === 'ar') {
    if (count === 1) return 'خطأ واحد للمراجعة';
    if (count === 2) return 'خطآن للمراجعة';
    if (count >= 3 && count <= 10) return `${count} أخطاء للمراجعة`;
    return `${count} خطأ للمراجعة`;
  }
  if (locale === 'en') {
    return count === 1 ? '1 error to review' : `${count} errors to review`;
  }
  return count === 1 ? '1 erreur à revoir' : `${count} erreurs à revoir`;
}

export function formatShortErrorCount(count: number, locale: Locale): string {
  if (locale === 'ar') {
    if (count === 1) return 'خطأ واحد';
    if (count === 2) return 'خطآن';
    if (count >= 3 && count <= 10) return `${count} أخطاء`;
    return `${count} خطأ`;
  }
  if (locale === 'en') {
    return count === 1 ? '1 error' : `${count} errors`;
  }
  return count === 1 ? '1 erreur' : `${count} erreurs`;
}

export function formatViewedProgress(done: number, total: number, locale: Locale): string {
  if (locale === 'ar') {
    return `${done} / ${total} مُطالَع`;
  }
  if (locale === 'en') {
    return `${done} / ${total} viewed`;
  }
  return `${done} / ${total} vus`;
}

export function formatHoursLabel(
  kind: 'cours' | 'td',
  hours: number,
  locale: Locale
): string {
  if (kind === 'cours') {
    if (locale === 'ar') return `${hours} سا محاضرة`;
    if (locale === 'en') return `${hours}h lectures`;
    return `${hours}h cours`;
  }
  if (locale === 'ar') return `${hours} سا أعمال موجهة`;
  if (locale === 'en') return `${hours}h tutorials`;
  return `${hours}h TD`;
}

export function formatAccuracyBadge(accuracyPct: number | null, locale: Locale): string {
  if (accuracyPct === null) {
    if (locale === 'ar') return 'لا توجد محاولات بعد';
    if (locale === 'en') return 'Not attempted yet';
    return 'Pas encore tenté';
  }
  if (locale === 'ar') return `${accuracyPct}% نجاح`;
  if (locale === 'en') return `${accuracyPct}% accuracy`;
  return `${accuracyPct}% réussite`;
}

export function formatLinkedQcmLabel(count: number, locale: Locale): string {
  if (locale === 'ar') {
    if (count === 0) return '0 سؤال MCQ مرتبط';
    if (count === 1) return 'سؤال MCQ واحد';
    return `${count} أسئلة MCQ`;
  }
  if (locale === 'en') {
    return count === 1 ? '1 linked MCQ' : `${count} linked MCQs`;
  }
  return count === 1 ? '1 QCM lié' : `${count} QCM liés`;
}

export function formatModuleQcmButton(count: number, locale: Locale): string {
  if (locale === 'ar') return `أسئلة المحاضرة (${count})`;
  if (locale === 'en') return `Lecture MCQs (${count})`;
  return `QCM du cours (${count})`;
}

export function formatLinkedExamQcmButton(count: number, locale: Locale): string {
  if (locale === 'ar') return `وضع الامتحان (${count})`;
  if (locale === 'en') return `Exam mode (${count})`;
  return `Mode Examen (${count})`;
}

export function formatResourceFormatLabel(
  format: string,
  locale: Locale
): string {
  const upper = String(format ?? '').toUpperCase();
  if (upper === 'OTHER') {
    return locale === 'ar' ? 'ملف' : locale === 'en' ? 'FILE' : 'FICHIER';
  }
  return upper;
}

export function formatSizeMb(sizeMb: number, locale: Locale): string {
  const unit = locale === 'ar' ? 'م.ب' : locale === 'fr' ? 'Mo' : 'MB';
  const num = Number.isInteger(sizeMb) ? String(sizeMb) : sizeMb.toFixed(1);
  return `${num} ${unit}`;
}

function normalizeModuleKey(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MODULE_DISPLAY_NAMES: Record<string, { fr: string; en: string; ar: string }> = {
  anglais: { fr: 'Anglais', en: 'English', ar: 'اللغة الإنجليزية' },
  anatomie: { fr: 'Anatomie', en: 'Anatomy', ar: 'علم التشريح' },
  biochimie: { fr: 'Biochimie', en: 'Biochemistry', ar: 'الكيمياء الحيوية' },
  'biochimie clinique': { fr: 'Biochimie clinique', en: 'Clinical Biochemistry', ar: 'الكيمياء الحيوية السريرية' },
  'biochimie structurale': { fr: 'Biochimie structurale', en: 'Structural Biochemistry', ar: 'الكيمياء الحيوية البنيوية' },
  'biochimie metabolique': { fr: 'Biochimie métabolique', en: 'Metabolic Biochemistry', ar: 'الكيمياء الحيوية الأيضية' },
  'biologie animale': { fr: 'Biologie animale', en: 'Animal Biology', ar: 'بيولوجيا الحيوان' },
  'biologie cellulaire': { fr: 'Biologie cellulaire', en: 'Cell Biology', ar: 'بيولوجيا الخلية' },
  'biologie vegetale': { fr: 'Biologie végétale', en: 'Plant Biology', ar: 'بيولوجيا النبات' },
  biophysique: { fr: 'Biophysique', en: 'Biophysics', ar: 'الفيزياء الحيوية' },
  biostatistiques: { fr: 'Biostatistiques', en: 'Biostatistics', ar: 'الإحصاء الحيوي' },
  biostatistique: { fr: 'Biostatistique', en: 'Biostatistics', ar: 'الإحصاء الحيوي' },
  botanique: { fr: 'Botanique', en: 'Botany', ar: 'علم النبات' },
  'botanique pharmaceutique': { fr: 'Botanique pharmaceutique', en: 'Pharmaceutical Botany', ar: 'علم النبات الصيدلاني' },
  bromatologie: { fr: 'Bromatologie', en: 'Food Chemistry (Bromatology)', ar: 'علم الأغذية' },
  'chimie analytique': { fr: 'Chimie analytique', en: 'Analytical Chemistry', ar: 'الكيمياء التحليلية' },
  'chimie generale': { fr: 'Chimie générale', en: 'General Chemistry', ar: 'الكيمياء العامة' },
  'chimie generale et minerale': {
    fr: 'Chimie générale et minérale',
    en: 'General & Inorganic Chemistry',
    ar: 'الكيمياء العامة والمعدنية',
  },
  'chimie minerale': { fr: 'Chimie minérale', en: 'Inorganic Chemistry', ar: 'الكيمياء المعدنية' },
  'chimie organique': { fr: 'Chimie organique', en: 'Organic Chemistry', ar: 'الكيمياء العضوية' },
  'chimie therapeutique': { fr: 'Chimie thérapeutique', en: 'Medicinal Chemistry', ar: 'الكيمياء العلاجية' },
  'culture generale': { fr: 'Culture générale', en: 'General Knowledge', ar: 'الثقافة العامة' },
  'droit pharmaceutique': { fr: 'Droit pharmaceutique', en: 'Pharmaceutical Law', ar: 'القانون الصيدلاني' },
  'epidemiologie': { fr: 'Épidémiologie', en: 'Epidemiology', ar: 'علم الأوبئة' },
  galenique: { fr: 'Pharmacie galénique', en: 'Pharmaceutics (Galenic)', ar: 'الصيدلة الجالينوسية' },
  'pharmacie galenique': { fr: 'Pharmacie galénique', en: 'Pharmaceutics (Galenic)', ar: 'الصيدلة الجالينوسية' },
  genetique: { fr: 'Génétique', en: 'Genetics', ar: 'علم الوراثة' },
  hematologie: { fr: 'Hématologie', en: 'Hematology', ar: 'علم الدم' },
  histologie: { fr: 'Histologie', en: 'Histology', ar: 'علم الأنسجة' },
  'histologie embryologie': { fr: 'Histologie-Embryologie', en: 'Histology & Embryology', ar: 'علم الأنسجة والأجنة' },
  hydrologie: { fr: 'Hydrologie', en: 'Hydrology', ar: 'علم المياه' },
  'hygiene et sante': { fr: 'Hygiène et santé', en: 'Hygiene & Public Health', ar: 'النظافة والصحة' },
  immunologie: { fr: 'Immunologie', en: 'Immunology', ar: 'علم المناعة' },
  informatique: { fr: 'Informatique', en: 'Computer Science', ar: 'الإعلام الآلي' },
  mathematiques: { fr: 'Mathématiques', en: 'Mathematics', ar: 'الرياضيات' },
  microbiologie: { fr: 'Microbiologie', en: 'Microbiology', ar: 'علم الأحياء الدقيقة' },
  parasitologie: { fr: 'Parasitologie', en: 'Parasitology', ar: 'علم الطفيليات' },
  pharmacognosie: { fr: 'Pharmacognosie', en: 'Pharmacognosy', ar: 'العقاقير الطبية' },
  pharmacologie: { fr: 'Pharmacologie', en: 'Pharmacology', ar: 'علم الأدوية' },
  physiologie: { fr: 'Physiologie', en: 'Physiology', ar: 'علم وظائف الأعضاء' },
  physiopathologie: { fr: 'Physiopathologie', en: 'Pathophysiology', ar: 'فيزيولوجيا الأمراض' },
  physique: { fr: 'Physique', en: 'Physics', ar: 'الفيزياء' },
  'sante publique': { fr: 'Santé publique', en: 'Public Health', ar: 'الصحة العامة' },
  toxicologie: { fr: 'Toxicologie', en: 'Toxicology', ar: 'علم السموم' },
  securite: { fr: 'Sécurité et secourisme', en: 'Safety & First Aid', ar: 'الأمن والإسعافات الأولية' },
  deontologie: { fr: 'Déontologie pharmaceutique', en: 'Pharmaceutical Ethics', ar: 'أخلاقيات المهنة الصيدلانية' },
  'gestion pharmaceutique': { fr: 'Gestion pharmaceutique', en: 'Pharmacy Management', ar: 'تسيير الصيدليات' },
};

/**
 * Returns the localized module display name while leaving original Drive filenames
 * and official exam PDFs untouched.
 */
export function localizeModuleName(
  nameFr: string,
  nameAr: string | null | undefined,
  locale: Locale
): string {
  const key = normalizeModuleKey(nameFr);
  const mapped = MODULE_DISPLAY_NAMES[key];
  if (mapped) {
    return mapped[locale];
  }
  if (locale === 'ar') {
    return nameAr && nameAr.trim().length > 0 ? nameAr : nameFr;
  }
  return nameFr;
}

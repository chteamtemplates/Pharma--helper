import type { Locale } from '../i18n/I18nContext';

const EN_ORDINALS: Record<number, string> = {
  1: '1st',
  2: '2nd',
  3: '3rd',
  4: '4th',
  5: '5th',
  6: '6th',
};

const AR_ORDINALS: Record<number, string> = {
  1: 'الأولى',
  2: 'الثانية',
  3: 'الثالثة',
  4: 'الرابعة',
  5: 'الخامسة',
  6: 'السادسة',
};

export function formatYearPharmacyLabel(year: number, locale: Locale): string {
  if (locale === 'en') {
    return `${EN_ORDINALS[year] ?? `${year}th`} Year · Pharmacy`;
  }
  if (locale === 'ar') {
    return `السنة ${AR_ORDINALS[year] ?? year} · صيدلة`;
  }
  return `${year === 1 ? '1re' : `${year}e`} Année · Pharmacie`;
}

export function formatYearTabLabel(year: number, locale: Locale): string {
  if (locale === 'en') return `Year ${year}`;
  if (locale === 'ar') return `السنة ${AR_ORDINALS[year] ?? year}`;
  return year === 1 ? '1re année' : `${year}e année`;
}

export function formatQuestionsCompletedToday(count: number, locale: Locale): string {
  if (locale === 'en') {
    if (count === 1) return '1 question completed today';
    return `${count} questions completed today`;
  }
  if (locale === 'ar') {
    if (count === 0) return 'لا توجد أسئلة محلولة اليوم';
    if (count === 1) return 'سؤال واحد محلول اليوم';
    if (count === 2) return 'سؤالان محلولان اليوم';
    if (count >= 3 && count <= 10) return `${count} أسئلة محلولة اليوم`;
    return `${count} سؤالاً محلولاً اليوم`;
  }
  if (count === 0) return 'Aucune question complétée aujourd’hui';
  if (count === 1) return '1 question complétée aujourd’hui';
  return `${count} questions complétées aujourd’hui`;
}

export function formatCardsDue(count: number, locale: Locale): string {
  if (locale === 'en') {
    if (count === 1) return '1 card due';
    return `${count} cards due`;
  }
  if (locale === 'ar') {
    if (count === 0) return 'لا توجد بطاقات مستحقة';
    if (count === 1) return 'بطاقة واحدة مستحقة';
    if (count === 2) return 'بطاقتان مستحقتان';
    if (count >= 3 && count <= 10) return `${count} بطاقات مستحقة`;
    return `${count} بطاقة مستحقة`;
  }
  if (count === 0) return 'aucune carte à réviser';
  if (count === 1) return '1 carte à réviser';
  return `${count} cartes à réviser`;
}

export function formatHeroActivitySubtitle(
  questionsToday: number,
  cardsDue: number,
  locale: Locale
): string {
  return `${formatQuestionsCompletedToday(questionsToday, locale)} · ${formatCardsDue(cardsDue, locale)}`;
}

export function formatChapterCount(count: number, locale: Locale): string {
  if (locale === 'en') {
    return count === 1 ? '1 chapter' : `${count} chapters`;
  }
  if (locale === 'ar') {
    if (count === 0) return 'لا توجد فصول';
    if (count === 1) return 'فصل واحد';
    if (count === 2) return 'فصلان';
    if (count >= 3 && count <= 10) return `${count} فصول`;
    return `${count} فصلاً`;
  }
  return count <= 1 ? `${count} chapitre` : `${count} chapitres`;
}

export function formatStreakCount(count: number, locale: Locale): string {
  if (locale === 'en') {
    return count === 1 ? '1 day' : `${count} days`;
  }
  if (locale === 'ar') {
    if (count === 0) return '0 يوم';
    if (count === 1) return 'يوم واحد';
    if (count === 2) return 'يومان';
    if (count >= 3 && count <= 10) return `${count} أيام`;
    return `${count} يوماً`;
  }
  return count <= 1 ? `${count} jour` : `${count} jours`;
}

export function formatQuestionBankProgress(
  answered: number,
  total: number,
  locale: Locale
): string {
  if (locale === 'en') {
    return `${answered} / ${total} ${total === 1 ? 'question' : 'questions'}`;
  }
  if (locale === 'ar') {
    if (total === 1) return `${answered} / 1 سؤال`;
    if (total >= 3 && total <= 10) return `${answered} / ${total} أسئلة`;
    return `${answered} / ${total} سؤالاً`;
  }
  return `${answered} / ${total} ${total <= 1 ? 'question' : 'questions'}`;
}

export function formatDistinctQuestionsAndAttempts(
  distinct: number,
  attempts: number,
  locale: Locale
): string {
  if (locale === 'en') {
    const q = distinct === 1 ? '1 distinct question' : `${distinct} distinct questions`;
    const a = attempts === 1 ? '1 attempt' : `${attempts} attempts`;
    return `${q} · ${a}`;
  }
  if (locale === 'ar') {
    const q =
      distinct === 0
        ? '0 سؤال فريد'
        : distinct === 1
          ? 'سؤال فريد واحد'
          : distinct === 2
            ? 'سؤالان فريدان'
            : distinct >= 3 && distinct <= 10
              ? `${distinct} أسئلة فريدة`
              : `${distinct} سؤالاً فريداً`;
    const a =
      attempts === 0
        ? '0 محاولة'
        : attempts === 1
          ? 'محاولة واحدة'
          : attempts === 2
            ? 'محاولتان'
            : attempts >= 3 && attempts <= 10
              ? `${attempts} محاولات`
              : `${attempts} محاولة`;
    return `${q} · ${a}`;
  }
  const q =
    distinct <= 1
      ? `${distinct} question distincte`
      : `${distinct} questions distinctes`;
  const a = attempts <= 1 ? `${attempts} tentative` : `${attempts} tentatives`;
  return `${q} · ${a}`;
}

export function formatActiveDaysAndExams(
  days: number,
  exams: number,
  locale: Locale
): string {
  if (locale === 'en') {
    const d = days === 1 ? '1 active day' : `${days} active days`;
    const e = exams === 1 ? '1 exam' : `${exams} exams`;
    return `${d} · ${e}`;
  }
  if (locale === 'ar') {
    const d =
      days === 0
        ? '0 يوم نشط'
        : days === 1
          ? 'يوم نشط واحد'
          : days === 2
            ? 'يومان نشطان'
            : days >= 3 && days <= 10
              ? `${days} أيام نشطة`
              : `${days} يوماً نشطاً`;
    const e =
      exams === 0
        ? '0 امتحان'
        : exams === 1
          ? 'امتحان واحد'
          : exams === 2
            ? 'امتحانان'
            : exams >= 3 && exams <= 10
              ? `${exams} امتحانات`
              : `${exams} امتحاناً`;
    return `${d} · ${e}`;
  }
  const d = days <= 1 ? `${days} jour actif` : `${days} jours actifs`;
  const e = exams <= 1 ? `${exams} examen` : `${exams} examens`;
  return `${d} · ${e}`;
}

export function formatFinishedExamsSummary(
  count: number,
  best: number,
  locale: Locale
): string {
  if (locale === 'en') {
    return `${count === 1 ? '1 finished exam' : `${count} finished exams`} · best ${best}%`;
  }
  if (locale === 'ar') {
    const e =
      count === 1
        ? 'امتحان منجز واحد'
        : count === 2
          ? 'امتحانان منجزان'
          : count >= 3 && count <= 10
            ? `${count} امتحانات منجزة`
            : `${count} امتحاناً منجزاً`;
    return `${e} · أفضل نتيجة ${best}%`;
  }
  return `${count <= 1 ? `${count} examen terminé` : `${count} examens terminés`} · meilleur ${best}%`;
}

export function formatDistinctVsTotal(
  distinct: number,
  total: number,
  attempts: number,
  locale: Locale
): string {
  if (locale === 'en') {
    return `${distinct}/${total} distinct · ${attempts === 1 ? '1 answer' : `${attempts} answers`}`;
  }
  if (locale === 'ar') {
    const a =
      attempts === 0
        ? '0 إجابة'
        : attempts === 1
          ? 'إجابة واحدة'
          : attempts === 2
            ? 'إجابتان'
            : attempts >= 3 && attempts <= 10
              ? `${attempts} إجابات`
              : `${attempts} إجابة`;
    return `${distinct}/${total} فريدة · ${a}`;
  }
  return `${distinct}/${total} distinctes · ${attempts <= 1 ? `${attempts} réponse` : `${attempts} réponses`}`;
}

export function formatOpenMistakesCount(count: number, locale: Locale): string {
  if (locale === 'en') return count === 1 ? '1 open mistake' : `${count} open mistakes`;
  if (locale === 'ar') {
    if (count === 1) return 'خطأ مفتوح واحد';
    if (count === 2) return 'خطآن مفتوحان';
    if (count >= 3 && count <= 10) return `${count} أخطاء مفتوحة`;
    return `${count} خطأً مفتوحاً`;
  }
  return count <= 1 ? `${count} erreur ouverte` : `${count} erreurs ouvertes`;
}

export function formatDueFlashcardsCount(count: number, locale: Locale): string {
  if (locale === 'en') return count === 1 ? '1 due card' : `${count} due cards`;
  if (locale === 'ar') {
    if (count === 1) return 'بطاقة مستحقة واحدة';
    if (count === 2) return 'بطاقتان مستحقتان';
    if (count >= 3 && count <= 10) return `${count} بطاقات مستحقة`;
    return `${count} بطاقة مستحقة`;
  }
  return count <= 1 ? `${count} carte due` : `${count} cartes dues`;
}

export function formatWrongTimesCount(count: number, locale: Locale): string {
  if (locale === 'en') return count === 1 ? '1 miss' : `${count} misses`;
  if (locale === 'ar') {
    if (count === 1) return 'إخفاق واحد';
    if (count === 2) return 'إخفاقان';
    if (count >= 3 && count <= 10) return `${count} إخفاقات`;
    return `${count} إخفاقاً`;
  }
  return count <= 1 ? `${count} échec` : `${count} échecs`;
}

export function formatYearBankSummary(
  publishedQuestions: number,
  activeModules: number,
  chapters: number,
  locale: Locale
): string {
  const parts: string[] = [];
  if (publishedQuestions > 0) {
    if (locale === 'en') {
      parts.push(
        publishedQuestions === 1
          ? '1 published question'
          : `${publishedQuestions} published questions`
      );
    } else if (locale === 'ar') {
      parts.push(
        publishedQuestions === 1
          ? 'سؤال منشور واحد'
          : publishedQuestions === 2
            ? 'سؤالان منشوران'
            : publishedQuestions >= 3 && publishedQuestions <= 10
              ? `${publishedQuestions} أسئلة منشورة`
              : `${publishedQuestions} سؤالاً منشوراً`
      );
    } else {
      parts.push(
        publishedQuestions === 1
          ? '1 question publiée'
          : `${publishedQuestions} questions publiées`
      );
    }
  }
  if (activeModules > 0) {
    if (locale === 'en') {
      parts.push(activeModules === 1 ? '1 active module' : `${activeModules} active modules`);
    } else if (locale === 'ar') {
      parts.push(
        activeModules === 1
          ? 'مقياس نشط واحد'
          : activeModules === 2
            ? 'مقياسان نشطان'
            : activeModules >= 3 && activeModules <= 10
              ? `${activeModules} مقاييس نشطة`
              : `${activeModules} مقياساً نشطاً`
      );
    } else {
      parts.push(activeModules === 1 ? '1 module actif' : `${activeModules} modules actifs`);
    }
  }
  if (chapters > 0) {
    parts.push(formatChapterCount(chapters, locale));
  }
  return parts.join(' · ');
}

export function getWeekdayInitials(locale: Locale): string[] {
  // Monday -> Sunday (matches ISO week)
  if (locale === 'fr') return ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
  if (locale === 'ar') return ['إ', 'ث', 'أ', 'خ', 'ج', 'س', 'ح'];
  return ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
}



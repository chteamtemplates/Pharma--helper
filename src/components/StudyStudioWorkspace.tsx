import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Transformer } from 'markmap-lib';
import { Markmap } from 'markmap-view';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Compass,
  Crown,
  ExternalLink,
  Eye,
  FileText,
  Layers,
  Lightbulb,
  Link2,
  Loader2,
  Maximize2,
  Network,
  Quote,
  RefreshCw,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useI18n, type Locale } from '../i18n/I18nContext';
import {
  formatResourceFormatLabel,
  formatSizeMb,
  localizeModuleName,
  localizeResourceType,
} from '../lib/i18nFormat';
import { detectTextDirection } from '../lib/bidi';
import { BidiText } from './BidiText';
import { Dialog, DialogContent } from './ui/dialog';
import { ProUpgradeModal } from './ProUpgradeModal';
import {
  StudioPublishModal,
  type ArtifactPublicationRecord,
} from './StudioPublishModal';
import type { ApiUser, SubscriptionStatusResponse } from '../lib/api';

type ArtifactType = 'mindmap' | 'flashcards' | 'quiz' | 'summary';
type ArtifactLanguage = 'mix' | 'fr' | 'ar' | 'en';
type DifficultyLevel = 'easy' | 'medium' | 'hard';

interface LinkedRevisionResource {
  id: string;
  module_id: string;
  module_name: string;
  module_name_ar: string;
  module_slug: string;
  year_level: number;
  type: 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
  title: string;
  summary_md: string | null;
  file_format: string;
  file_size_mb: number | null;
  is_scanned: boolean;
  preview_url: string | null;
  view_url: string;
  download_url: string | null;
}

interface SourcePrefill {
  title: string;
  moduleName: string;
  text: string;
  nonce: number;
}

function readStudioResourceIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (hash.startsWith('#studio') && qIdx !== -1) {
    const hashParams = new URLSearchParams(hash.slice(qIdx + 1));
    const id = hashParams.get('resourceId')?.trim();
    if (id) return id;
  }
  const searchParams = new URLSearchParams(window.location.search);
  const fallback = searchParams.get('resourceId')?.trim();
  return fallback || null;
}

function clearStudioResourceIdFromUrl(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.delete('resourceId');
  const nextHash = url.hash.startsWith('#studio?') ? '#studio' : url.hash;
  window.history.replaceState(null, '', `${url.pathname}${url.search}${nextHash}`);
}

interface StudyArtifactMeta {
  id: string;
  type: ArtifactType;
  language: ArtifactLanguage;
  createdAt: string;
}

interface StudySourceSummary {
  id: string;
  title: string;
  moduleName: string | null;
  sourceHash: string;
  sourceType?: 'pdf' | 'text';
  resourceId?: string | null;
  pageCount?: number | null;
  textLength: number;
  createdAt: string;
  artifactTypes: ArtifactType[];
  artifacts: StudyArtifactMeta[];
}

function isLinkedPdfResource(res: LinkedRevisionResource | null): boolean {
  if (!res) return false;
  return (
    res.file_format?.toLowerCase() === 'pdf' &&
    Boolean(res.download_url || res.preview_url || /drive\.google\.com/i.test(res.view_url))
  );
}

interface MindmapPayload {
  title: string;
  markdown: string;
}

interface FlashcardItem {
  front: string;
  back: string;
  tag: string;
}

interface FlashcardsPayload {
  cards: FlashcardItem[];
}

interface QuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourceQuote: string;
}

interface QuizPayload {
  questions: QuizQuestion[];
}

interface SummaryPayload {
  hookTitle: string;
  storyIntro: string;
  bigPicture: string;
  keyTakeaways: string[];
  whyItMatters: string;
}

type ArtifactPayload = MindmapPayload | FlashcardsPayload | QuizPayload | SummaryPayload;

interface UserQuota {
  plan: 'free' | 'pro';
  tier?: 'free' | 'pro';
  isPro?: boolean;
  isAdmin?: boolean;
  proExpiresAt?: string | null;
  dailyAiUsed: number;
  usedToday?: number;
  dailyAiLimit: number | null;
  dailyLimit?: number | null;
  remainingToday: number | null;
  resetsAt?: string;
}

interface GenerateResponse<T> {
  cached: boolean;
  id: string;
  sourceId: string;
  type: ArtifactType;
  language: ArtifactLanguage;
  payload: T;
  createdAt: string;
  usage?: UserQuota;
}

type StudioCopy = {
  eyebrow: string;
  title: string;
  subtitle: string;
  uploadTitle: string;
  modePdf: string;
  modeText: string;
  dropHint: string;
  dropSub: string;
  selectFile: string;
  selectedFile: string;
  fieldTitle: string;
  fieldTitlePlaceholder: string;
  fieldModule: string;
  fieldModulePlaceholder: string;
  fieldText: string;
  fieldTextPlaceholder: string;
  charLimitHint: string;
  saveSource: string;
  savingSource: string;
  deduplicatedNotice: string;
  savedSuccess: string;
  pdfOnlyError: string;
  pdfSizeError: string;
  emptyInputError: string;
  sourcesTitle: string;
  sourcesEmpty: string;
  loadingSources: string;
  deleteConfirm: string;
  deleteLabel: string;
  noSourceSelected: string;
  noSourceSelectedSub: string;
  langToggleLabel: string;
  tabMindmap: string;
  tabFlashcards: string;
  tabQuiz: string;
  tabSummary: string;
  generate: string;
  regenerate: string;
  regenerating: string;
  generating: string;
  generatingSteps: string[];
  disclaimerText: string;
  quotaProLabel: string;
  quotaFreeLabel: (used: number, limit: number) => string;
  quotaCountProHint: string;
  settingsTitle: string;
  settingsCount: string;
  settingsDifficulty: string;
  difficultyEasy: string;
  difficultyMedium: string;
  difficultyHard: string;
  settingsFocus: string;
  settingsFocusPlaceholder: string;
  summaryBigPicture: string;
  summaryTakeaways: string;
  summaryWhyItMatters: string;
  cachedBadge: string;
  freshBadge: string;
  emptyArtifactHint: string;
  error503: string;
  genericError: string;
  zoomIn: string;
  zoomOut: string;
  fitView: string;
  expandAll: string;
  collapseAll: string;
  cardFront: string;
  cardBack: string;
  tapToFlip: string;
  prevCard: string;
  nextCard: string;
  resetDeck: string;
  quizScore: string;
  quizAnswered: string;
  quizExplanation: string;
  quizSourceQuote: string;
  quizReset: string;
  chars: string;
  progressSaved: string;
};

const COPY: Record<Locale, StudioCopy> = {
  fr: {
    eyebrow: 'Study Studio · V1',
    title: 'Transformez vos cours en outils de révision',
    subtitle:
      'Importez un PDF (10 Mo max) ou collez un extrait de cours pour générer des cartes mentales interactives, des flashcards et des QCM avec citation source.',
    uploadTitle: 'Ajouter une source',
    modePdf: 'Importer un PDF',
    modeText: 'Coller du texte',
    dropHint: 'Glissez-déposez un fichier PDF ici',
    dropSub: 'Format PDF uniquement · max 10 Mo · 60 000 caractères extraits max',
    selectFile: 'Choisir un PDF',
    selectedFile: 'Fichier sélectionné',
    fieldTitle: 'Titre',
    fieldTitlePlaceholder: 'Ex. Pharmacocinétique — Absorption',
    fieldModule: 'Module (optionnel)',
    fieldModulePlaceholder: 'Ex. Pharmacologie',
    fieldText: 'Texte du cours',
    fieldTextPlaceholder: 'Collez ici le contenu de votre cours ou résumé...',
    charLimitHint: 'caractères',
    saveSource: 'Enregistrer la source',
    savingSource: 'Extraction & enregistrement...',
    deduplicatedNotice: 'Cette source existait déjà et a été sélectionnée.',
    savedSuccess: 'Source enregistrée avec succès.',
    pdfOnlyError: 'Seuls les fichiers PDF (.pdf) sont acceptés.',
    pdfSizeError: 'Le fichier PDF dépasse la limite de 10 Mo.',
    emptyInputError: 'Veuillez sélectionner un PDF ou renseigner un titre et du texte.',
    sourcesTitle: 'Sources enregistrées',
    sourcesEmpty: 'Aucune source pour le moment. Importez un PDF ou collez du texte pour commencer.',
    loadingSources: 'Chargement des sources...',
    deleteConfirm: 'Supprimer cette source et tous ses éléments générés ?',
    deleteLabel: 'Supprimer la source',
    noSourceSelected: 'Sélectionnez une source',
    noSourceSelectedSub: 'Choisissez un cours dans la liste à gauche ou ajoutez-en un nouveau.',
    langToggleLabel: 'Langue des explications',
    tabMindmap: 'Carte mentale',
    tabFlashcards: 'Flashcards',
    tabQuiz: 'Quiz QCM',
    tabSummary: 'Résumé',
    generate: 'Générer',
    regenerate: 'Régénérer',
    regenerating: 'Chargement...',
    generating: 'Génération via IA en cours...',
    generatingSteps: [
      'Analyse approfondie de votre cours en cours…',
      'Repérage des notions clés, mécanismes et pièges d’examen…',
      'Vérification de la rigueur scientifique à partir de votre source…',
      'Structuration claire et précise de votre outil de révision…',
      'Encore quelques instants — un contenu de qualité vaut l’attente !',
    ],
    disclaimerText:
      'Avertissement : le contenu généré par l’IA est fourni uniquement comme aide à la révision et ne remplace pas le cours officiel du professeur ni les références académiques.',
    quotaProLabel: 'Pro Illimité',
    quotaFreeLabel: (used, limit) => `${used}/${limit} aujourd'hui`,
    quotaCountProHint: 'Pro',
    settingsTitle: 'Paramètres de génération',
    settingsCount: 'Nombre',
    settingsDifficulty: 'Difficulté',
    difficultyEasy: 'Facile',
    difficultyMedium: 'Moyen',
    difficultyHard: 'Difficile',
    settingsFocus: 'Focus / Sujet (optionnel)',
    settingsFocusPlaceholder: 'Ex. exceptions, mécanismes, comparaisons...',
    summaryBigPicture: 'Vue d’ensemble',
    summaryTakeaways: 'Points clés à retenir',
    summaryWhyItMatters: 'Pourquoi c’est important pour l’examen',
    cachedBadge: 'En cache',
    freshBadge: 'Nouveau',
    emptyArtifactHint: 'Cliquez sur « Générer » pour créer ce contenu à partir de la source sélectionnée.',
    error503:
      'La génération IA est indisponible : le service IA n’est pas configuré sur le serveur.',
    genericError: 'Une erreur est survenue. Veuillez réessayer.',
    zoomIn: 'Zoom avant',
    zoomOut: 'Zoom arrière',
    fitView: 'Recentrer',
    expandAll: 'Tout déplier',
    collapseAll: 'Tout replier',
    cardFront: 'Question',
    cardBack: 'Réponse',
    tapToFlip: 'Cliquez pour retourner la carte',
    prevCard: 'Précédente',
    nextCard: 'Suivante',
    resetDeck: 'Recommencer',
    quizScore: 'Score',
    quizAnswered: 'Répondu',
    quizExplanation: 'Explication',
    quizSourceQuote: 'Extrait du cours',
    quizReset: 'Réinitialiser le quiz',
    chars: 'car.',
    progressSaved: 'Sauvegardé',
  },
  en: {
    eyebrow: 'Study Studio · V1',
    title: 'Turn your lectures into study assets',
    subtitle:
      'Upload a PDF (max 10 MB) or paste lecture text to generate interactive mind maps, flashcards, and source-grounded QCM quizzes.',
    uploadTitle: 'Add a source',
    modePdf: 'Upload PDF',
    modeText: 'Paste text',
    dropHint: 'Drag and drop a PDF file here',
    dropSub: 'PDF only · max 10 MB · capped at 60,000 extracted chars',
    selectFile: 'Choose PDF',
    selectedFile: 'Selected file',
    fieldTitle: 'Title',
    fieldTitlePlaceholder: 'e.g. Pharmacokinetics — Absorption',
    fieldModule: 'Module (optional)',
    fieldModulePlaceholder: 'e.g. Pharmacology',
    fieldText: 'Lecture text',
    fieldTextPlaceholder: 'Paste your lecture notes or summary here...',
    charLimitHint: 'characters',
    saveSource: 'Save source',
    savingSource: 'Extracting & saving...',
    deduplicatedNotice: 'This source already existed and has been selected.',
    savedSuccess: 'Source saved successfully.',
    pdfOnlyError: 'Only PDF files (.pdf) are allowed.',
    pdfSizeError: 'The PDF file exceeds the 10 MB limit.',
    emptyInputError: 'Please choose a PDF file or enter both a title and text.',
    sourcesTitle: 'Saved sources',
    sourcesEmpty: 'No saved sources yet. Upload a PDF or paste text to get started.',
    loadingSources: 'Loading sources...',
    deleteConfirm: 'Delete this source and all of its generated artifacts?',
    deleteLabel: 'Delete source',
    noSourceSelected: 'Select a source',
    noSourceSelectedSub: 'Pick a course source from the list or add a new one.',
    langToggleLabel: 'Explanation language',
    tabMindmap: 'Mind Map',
    tabFlashcards: 'Flashcards',
    tabQuiz: 'Quiz',
    tabSummary: 'Summary',
    generate: 'Generate',
    regenerate: 'Regenerate',
    regenerating: 'Loading...',
    generating: 'Generating with AI...',
    generatingSteps: [
      'Carefully analyzing your lecture material…',
      'Identifying exam-relevant concepts, mechanisms, and traps…',
      'Checking scientific accuracy against your source text…',
      'Crafting clear, structured study content for active recall…',
      'Almost ready — thorough exam prep takes just a moment!',
    ],
    disclaimerText:
      'Disclaimer: AI-generated content is provided for study assistance only and does not replace your professor’s official lecture or reference materials.',
    quotaProLabel: 'Pro Unlimited',
    quotaFreeLabel: (used, limit) => `${used}/${limit} today`,
    quotaCountProHint: 'Pro',
    settingsTitle: 'Generation settings',
    settingsCount: 'Count',
    settingsDifficulty: 'Difficulty',
    difficultyEasy: 'Easy',
    difficultyMedium: 'Medium',
    difficultyHard: 'Hard',
    settingsFocus: 'Focus / Topic (optional)',
    settingsFocusPlaceholder: 'e.g. exceptions, mechanisms, comparisons...',
    summaryBigPicture: 'The big picture',
    summaryTakeaways: 'Key takeaways',
    summaryWhyItMatters: 'Why it matters for the exam',
    cachedBadge: 'Cached',
    freshBadge: 'Fresh',
    emptyArtifactHint: 'Click "Generate" to build this study asset from the selected source.',
    error503:
      'AI generation is currently unavailable: the AI service is not configured on the server.',
    genericError: 'Something went wrong. Please try again.',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    fitView: 'Fit / Reset',
    expandAll: 'Expand all',
    collapseAll: 'Collapse all',
    cardFront: 'Front',
    cardBack: 'Back',
    tapToFlip: 'Click to flip card',
    prevCard: 'Previous',
    nextCard: 'Next',
    resetDeck: 'Reset',
    quizScore: 'Score',
    quizAnswered: 'Answered',
    quizExplanation: 'Explanation',
    quizSourceQuote: 'Source quote',
    quizReset: 'Reset quiz',
    chars: 'chars',
    progressSaved: 'Progress saved',
  },
  ar: {
    eyebrow: 'استوديو المراجعة · V1',
    title: 'حوّل دروسك إلى أدوات مراجعة تفاعلية',
    subtitle:
      'ارفع ملف PDF (بحد أقصى 10 ميغابايت) أو الصق نص الدرس لتوليد خرائط ذهنية تفاعلية وبطاقات مراجعة وأسئلة QCM مع اقتباس من المصدر.',
    uploadTitle: 'إضافة مصدر',
    modePdf: 'رفع PDF',
    modeText: 'لصق نص',
    dropHint: 'اسحب وأفلت ملف PDF هنا',
    dropSub: 'ملفات PDF فقط · حد أقصى 10 ميغابايت · حتى 60,000 حرف',
    selectFile: 'اختر ملف PDF',
    selectedFile: 'الملف المحدد',
    fieldTitle: 'العنوان',
    fieldTitlePlaceholder: 'مثال: Pharmacocinétique — Absorption',
    fieldModule: 'الوحدة (اختياري)',
    fieldModulePlaceholder: 'مثال: Pharmacologie',
    fieldText: 'نص الدرس',
    fieldTextPlaceholder: 'الصق محتوى الدرس أو الملخص هنا...',
    charLimitHint: 'حرف',
    saveSource: 'حفظ المصدر',
    savingSource: 'جاري الاستخراج والحفظ...',
    deduplicatedNotice: 'هذا المصدر موجود مسبقًا وتم تحديده.',
    savedSuccess: 'تم حفظ المصدر بنجاح.',
    pdfOnlyError: 'يُسمح بملفات PDF فقط.',
    pdfSizeError: 'حجم ملف PDF يتجاوز الحد المسموح (10 ميغابايت).',
    emptyInputError: 'يرجى اختيار ملف PDF أو إدخال العنوان والنص.',
    sourcesTitle: 'المصادر المحفوظة',
    sourcesEmpty: 'لا توجد مصادر بعد. ارفع ملف PDF أو الصق نصًا للبدء.',
    loadingSources: 'جاري تحميل المصادر...',
    deleteConfirm: 'هل تريد حذف هذا المصدر وجميع المحتويات المولّدة منه؟',
    deleteLabel: 'حذف المصدر',
    noSourceSelected: 'اختر مصدرًا',
    noSourceSelectedSub: 'حدد درسًا من القائمة أو أضف مصدرًا جديدًا.',
    langToggleLabel: 'لغة الشرح',
    tabMindmap: 'خريطة ذهنية',
    tabFlashcards: 'بطاقات',
    tabQuiz: 'اختبار QCM',
    tabSummary: 'ملخص مشوّق',
    generate: 'توليد',
    regenerate: 'إعادة التوليد',
    regenerating: 'جاري التحميل...',
    generating: 'جاري التوليد بالذكاء الاصطناعي...',
    generatingSteps: [
      'جارٍ تحليل الدرس بعمق وتركيز…',
      'يتم استخراج النقاط المهمة للامتحان والآليات والفخاخ الشائعة…',
      'التحقق من الدقة العلمية اعتمادًا على نص المصدر…',
      'صياغة محتوى منظم ودقيق للمراجعة الفعّالة…',
      'لحظات قليلة فقط — الدقة العلمية تستحق الانتظار!',
    ],
    disclaimerText:
      'تنبيه: المحتوى المولّد بالذكاء الاصطناعي مخصّص للمساعدة في المراجعة فقط ولا يغني عن درس الأستاذ الرسمي أو المراجع المعتمدة.',
    quotaProLabel: 'Pro غير محدود',
    quotaFreeLabel: (used, limit) => `${used}/${limit} اليوم`,
    quotaCountProHint: 'Pro',
    settingsTitle: 'إعدادات التوليد',
    settingsCount: 'العدد',
    settingsDifficulty: 'الصعوبة',
    difficultyEasy: 'سهل',
    difficultyMedium: 'متوسط',
    difficultyHard: 'صعب',
    settingsFocus: 'التركيز / الموضوع (اختياري)',
    settingsFocusPlaceholder: 'مثال: الاستثناءات، الآليات، المقارنات...',
    summaryBigPicture: 'الصورة الكاملة',
    summaryTakeaways: 'أهم الأفكار',
    summaryWhyItMatters: 'لماذا يهمك هذا في الامتحان',
    cachedBadge: 'مخزّن مؤقتًا',
    freshBadge: 'جديد',
    emptyArtifactHint: 'اضغط على «توليد» لإنشاء هذا المحتوى من المصدر المحدد.',
    error503:
      'التوليد بالذكاء الاصطناعي غير متاح حاليًا: خدمة الذكاء الاصطناعي غير مضبوطة على الخادم.',
    genericError: 'حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.',
    zoomIn: 'تكبير',
    zoomOut: 'تصغير',
    fitView: 'إعادة ضبط',
    expandAll: 'توسيع الكل',
    collapseAll: 'طي الكل',
    cardFront: 'السؤال',
    cardBack: 'الإجابة',
    tapToFlip: 'انقر لقلب البطاقة',
    prevCard: 'السابق',
    nextCard: 'التالي',
    resetDeck: 'إعادة البدء',
    quizScore: 'النتيجة',
    quizAnswered: 'تمت الإجابة',
    quizExplanation: 'الشرح',
    quizSourceQuote: 'اقتباس من الدرس',
    quizReset: 'إعادة الاختبار',
    chars: 'حرف',
    progressSaved: 'تم الحفظ',
  },
};

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 60_000;
const OPTION_LABELS = ['A', 'B', 'C', 'D'];
const STUDIO_PREFS_KEY = 'pharma-helper:studio:prefs:v1';

function flashcardsStorageKey(sourceId: string, language: ArtifactLanguage): string {
  return `pharma-helper:studio:flashcards:v1:${sourceId}:${language}`;
}

function quizStorageKey(sourceId: string, language: ArtifactLanguage): string {
  return `pharma-helper:studio:quiz:v1:${sourceId}:${language}`;
}

function safeStorageGet<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: unknown): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function safeStorageRemove(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

const markmapTransformer = new Transformer();
type MarkmapNode = ReturnType<typeof markmapTransformer.transform>['root'];

/**
 * Strip potentially dangerous HTML / URLs / inline handlers from AI-generated
 * markdown before feeding it into markmap-lib / markmap-view.
 */
function sanitizeMarkdownForMarkmap(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
    .replace(/data\s*:\s*text\/html/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '');
}

/**
 * Decode HTML entities (such as `&#xe9;`, `&#xe8;`, `&quot;` emitted by markmap-lib)
 * into plain characters without using innerHTML on untrusted elements.
 */
function decodeHtmlEntities(input: string): string {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(input, 'text/html');
    return doc.documentElement.textContent ?? '';
  }
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Recursively decode HTML entities, strip any remaining tags/dangerous patterns,
 * and re-escape HTML-sensitive characters so markmap-view renders clean, inert text.
 */
function sanitizeMarkmapTree(node: MarkmapNode): MarkmapNode {
  const decoded = decodeHtmlEntities(node.content ?? '');
  const stripped = sanitizeMarkdownForMarkmap(decoded).trim();
  const escapedContent = stripped
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return {
    ...node,
    content: escapedContent,
    children: (node.children ?? []).map(sanitizeMarkmapTree),
  };
}

function setTreeFold(node: MarkmapNode, foldValue: number, depth = 0): void {
  if (depth > 0) {
    node.payload = { ...(node.payload ?? {}), fold: foldValue };
  }
  if (node.children) {
    for (const child of node.children) {
      setTreeFold(child, foldValue, depth + 1);
    }
  }
}

interface ApiErrorShape {
  error?: string;
}

async function readErrorMessage(res: Response, copy: StudioCopy): Promise<string> {
  try {
    const data = (await res.json()) as ApiErrorShape;
    if (data && typeof data.error === 'string' && data.error.trim()) {
      return data.error.trim();
    }
  } catch {
    // Ignore non-JSON error body
  }
  if (res.status === 503) {
    return copy.error503;
  }
  return copy.genericError;
}

async function readJsonSafe<T>(res: Response, copy: StudioCopy): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(copy.genericError);
  }
}

function formatCompactDate(iso: string, locale: Locale): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleDateString(locale === 'ar' ? 'ar-DZ' : locale === 'fr' ? 'fr-FR' : 'en-US', {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso;
  }
}

function formatLocaleInt(value: number, locale: Locale): string {
  return value.toLocaleString(locale === 'ar' ? 'ar-DZ' : locale === 'fr' ? 'fr-FR' : 'en-US');
}

const SVG_NS = 'http://www.w3.org/2000/svg';

type MarkmapLayoutNodeData = {
  state?: {
    key?: string | number;
    rect?: { x: number; y: number; width: number; height: number };
  };
  children?: unknown[];
  payload?: { fold?: number };
};

type MarkmapLinkData = {
  source?: { state?: { key?: string | number } };
  target?: { state?: { key?: string | number } };
};

function syncMindmapAnchors(svg: SVGSVGElement): void {
  const nodeCoords = new Map<
    string | number,
    { sourceX: number; sourceY: number; targetX: number; targetY: number }
  >();

  const nodes = svg.querySelectorAll<SVGGElement>('g.markmap-node');
  nodes.forEach((nodeEl) => {
    const data = (nodeEl as unknown as { __data__?: MarkmapLayoutNodeData }).__data__;
    const key = data?.state?.key;
    const rect = data?.state?.rect;
    if (key === undefined || !rect) return;

    const fo = nodeEl.querySelector<SVGForeignObjectElement>('foreignObject.markmap-foreign');
    const foX = Number(fo?.getAttribute('x') ?? 16);
    const foY = Number(fo?.getAttribute('y') ?? 0);
    const foAttrWidth = Number(fo?.getAttribute('width') ?? Math.max(0, rect.width - foX * 2));
    const foAttrHeight = Number(fo?.getAttribute('height') ?? rect.height);
    const cardEl = (fo?.querySelector<HTMLElement>('div') ?? fo?.firstElementChild) as HTMLElement | null;
    if (cardEl) {
      cardEl.setAttribute('dir', detectTextDirection(cardEl.textContent));
    }
    const foRect = fo?.getBoundingClientRect();
    const cardRect = cardEl?.getBoundingClientRect();
    const scale = foAttrWidth > 0 && foRect && foRect.width > 0 ? foRect.width / foAttrWidth : 1;
    const cardWidth =
      cardRect && cardRect.width > 0
        ? cardRect.width / scale
        : cardEl && cardEl.offsetWidth > 0
          ? cardEl.offsetWidth
          : foAttrWidth;
    const cardHeight =
      cardRect && cardRect.height > 0
        ? cardRect.height / scale
        : cardEl && cardEl.offsetHeight > 0
          ? cardEl.offsetHeight
          : foAttrHeight;

    const cardLeftLocal = foX;
    const cardRightLocal = foX + cardWidth;
    const cardCenterYLocal = foY + cardHeight / 2;

    const hasChildren = Boolean(data?.children && data.children.length > 0);
    const circle = nodeEl.querySelector<SVGCircleElement>(':scope > circle');
    let chevron = nodeEl.querySelector<SVGPathElement>(':scope > path.ph-mm-chevron');

    if (hasChildren && circle) {
      const badgeXLocal = cardRightLocal + 8;
      const badgeYLocal = cardCenterYLocal;

      circle.setAttribute('cx', String(badgeXLocal));
      circle.setAttribute('cy', String(badgeYLocal));
      circle.setAttribute('r', '9');
      circle.setAttribute('fill', '#111622');
      circle.setAttribute('fill-opacity', '1');
      circle.setAttribute('stroke', '#475569');
      circle.setAttribute('stroke-opacity', '1');
      circle.setAttribute('stroke-width', '1.5');

      if (!chevron) {
        chevron = document.createElementNS(SVG_NS, 'path');
        chevron.setAttribute('class', 'ph-mm-chevron');
        chevron.setAttribute('pointer-events', 'none');
      }

      const isCollapsed = Boolean(data?.payload?.fold);
      const chevronD = isCollapsed
        ? `M${badgeXLocal - 2},${badgeYLocal - 3.5}L${badgeXLocal + 2},${badgeYLocal}L${badgeXLocal - 2},${badgeYLocal + 3.5}`
        : `M${badgeXLocal + 2},${badgeYLocal - 3.5}L${badgeXLocal - 2},${badgeYLocal}L${badgeXLocal + 2},${badgeYLocal + 3.5}`;
      chevron.setAttribute('d', chevronD);

      // Keep toggle circle and chevron on top within the node group
      nodeEl.appendChild(circle);
      nodeEl.appendChild(chevron);

      nodeCoords.set(key, {
        sourceX: rect.x + badgeXLocal,
        sourceY: rect.y + badgeYLocal,
        targetX: rect.x + cardLeftLocal,
        targetY: rect.y + cardCenterYLocal,
      });
    } else {
      chevron?.remove();
      nodeCoords.set(key, {
        sourceX: rect.x + cardRightLocal,
        sourceY: rect.y + cardCenterYLocal,
        targetX: rect.x + cardLeftLocal,
        targetY: rect.y + cardCenterYLocal,
      });
    }
  });

  const links = svg.querySelectorAll<SVGPathElement>('path.markmap-link');
  links.forEach((linkEl) => {
    const linkData = (linkEl as unknown as { __data__?: MarkmapLinkData }).__data__;
    const srcKey = linkData?.source?.state?.key;
    const tgtKey = linkData?.target?.state?.key;
    if (srcKey === undefined || tgtKey === undefined) return;

    const src = nodeCoords.get(srcKey);
    const tgt = nodeCoords.get(tgtKey);
    if (!src || !tgt) return;

    const sx = src.sourceX;
    const sy = src.sourceY;
    const tx = tgt.targetX;
    const ty = tgt.targetY;
    const mx = (sx + tx) / 2;
    linkEl.setAttribute('d', `M${sx},${sy}C${mx},${sy},${mx},${ty},${tx},${ty}`);
  });

  // Ensure node groups (and their toggle badges) paint above all .markmap-link paths
  nodes.forEach((nodeEl) => {
    if (nodeEl.parentNode) {
      nodeEl.parentNode.appendChild(nodeEl);
    }
  });
}

const MindmapViewer = React.memo(function MindmapViewer({
  markdown,
  title,
  copy,
}: {
  markdown: string;
  title: string;
  copy: StudioCopy;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const mmRef = useRef<Markmap | null>(null);
  const rootNodeRef = useRef<MarkmapNode | null>(null);
  const syncTimersRef = useRef<number[]>([]);

  const scheduleAnchorSync = (svg: SVGSVGElement) => {
    syncTimersRef.current.forEach((id) => window.clearTimeout(id));
    syncTimersRef.current = [
      window.setTimeout(() => syncMindmapAnchors(svg), 40),
      window.setTimeout(() => syncMindmapAnchors(svg), 280),
    ];
  };

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const safeMd = sanitizeMarkdownForMarkmap(markdown);
    const { root } = markmapTransformer.transform(safeMd);
    const safeRoot = sanitizeMarkmapTree(root);
    rootNodeRef.current = safeRoot;

    if (!mmRef.current) {
      mmRef.current = Markmap.create(svg, {
        autoFit: true,
        fitRatio: 0.85,
        initialExpandLevel: 2,
        spacingVertical: 28,
        spacingHorizontal: 170,
        paddingX: 16,
        maxWidth: 240,
        lineWidth: () => 1.75,
        color: () => '#64748b',
        pan: true,
        zoom: true,
        duration: 240,
      });
    } else {
      mmRef.current.setOptions({ initialExpandLevel: 2, fitRatio: 0.85 });
    }
    void mmRef.current.setData(safeRoot);
    scheduleAnchorSync(svg);
    const timer = window.setTimeout(() => {
      void mmRef.current?.fit();
    }, 80);

    const handleSvgClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target && target.closest('circle')) {
        scheduleAnchorSync(svg);
        window.setTimeout(() => {
          void mmRef.current?.fit();
        }, 280);
      }
    };
    svg.addEventListener('click', handleSvgClick);

    return () => {
      window.clearTimeout(timer);
      syncTimersRef.current.forEach((id) => window.clearTimeout(id));
      syncTimersRef.current = [];
      svg.removeEventListener('click', handleSvgClick);
    };
  }, [markdown]);

  useEffect(() => {
    return () => {
      mmRef.current?.destroy();
      mmRef.current = null;
    };
  }, []);

  const handleFit = () => {
    void mmRef.current?.fit();
  };

  const handleZoom = (factor: number) => {
    void mmRef.current?.rescale(factor);
  };

  const handleFoldAll = (foldValue: number) => {
    const root = rootNodeRef.current;
    const mm = mmRef.current;
    const svg = svgRef.current;
    if (!root || !mm) return;
    mm.setOptions({ initialExpandLevel: foldValue === 0 ? -1 : 1, fitRatio: 0.85 });
    setTreeFold(root, foldValue, 0);
    void mm.setData(root);
    if (svg) scheduleAnchorSync(svg);
    window.setTimeout(() => {
      void mm.fit();
    }, 80);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          dir={detectTextDirection(title)}
          className="text-start text-sm font-semibold text-[var(--ph-text)] truncate"
        >
          <BidiText text={title} />
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleZoom(1.25)}
            aria-label={copy.zoomIn}
            title={copy.zoomIn}
            className="inline-flex h-8 items-center gap-1 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 text-xs text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleZoom(0.8)}
            aria-label={copy.zoomOut}
            title={copy.zoomOut}
            className="inline-flex h-8 items-center gap-1 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 text-xs text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleFoldAll(0)}
            className="inline-flex h-8 items-center gap-1 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 text-xs text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer"
          >
            <ChevronsUpDown className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{copy.expandAll}</span>
          </button>
          <button
            type="button"
            onClick={() => handleFoldAll(1)}
            className="inline-flex h-8 items-center gap-1 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 text-xs text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer"
          >
            <ChevronsDownUp className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{copy.collapseAll}</span>
          </button>
          <button
            type="button"
            onClick={handleFit}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 text-xs font-medium text-[var(--ph-primary-text)] hover:opacity-90 cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>{copy.fitView}</span>
          </button>
        </div>
      </div>

      <div
        dir="ltr"
        className="ph-mindmap-container relative h-[560px] min-h-[520px] w-full overflow-hidden rounded-[var(--ph-radius-inner)] border border-[#334155]/70 bg-[#111622]"
      >
        <style>{`
          .ph-mindmap-container svg {
            width: 100%;
            height: 100%;
            font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13.5px;
            line-height: 1.4;
            color: #f1f5f9;
          }
          .ph-mindmap-container .markmap-foreign {
            display: inline-block;
            overflow: visible;
            color: #f1f5f9;
            font-family: inherit;
            font-size: 13.5px;
            line-height: 1.4;
          }
          .ph-mindmap-container .markmap-foreign > div {
            display: inline-block;
            width: max-content;
            max-width: none;
            box-sizing: border-box;
            margin: 0;
            padding: 4px 10px;
            border: 1px solid #334155;
            border-radius: 8px;
            background-color: #1e2430;
            color: #f1f5f9;
            font-family: inherit;
            font-size: 13.5px;
            line-height: 1.4;
            font-weight: 500;
            white-space: nowrap;
            transition: background-color 150ms ease, border-color 150ms ease;
          }
          .ph-mindmap-container .markmap-foreign > div[dir="rtl"] {
            text-align: right;
            unicode-bidi: isolate;
          }
          .ph-mindmap-container .markmap-foreign > div[dir="ltr"] {
            text-align: left;
            unicode-bidi: isolate;
          }
          .ph-mindmap-container .markmap-node:hover .markmap-foreign > div {
            background-color: #262f40;
            border-color: #818cf8;
          }
          .ph-mindmap-container .markmap-link {
            fill: none;
            stroke: #64748b;
            stroke-opacity: 0.5;
            stroke-linecap: round;
          }
          .ph-mindmap-container .markmap-node > circle {
            cursor: pointer;
            r: 9px;
            fill: #111622;
            fill-opacity: 1;
            stroke: #475569;
            stroke-opacity: 1;
            stroke-width: 1.5px;
            transition: fill 150ms ease, stroke 150ms ease;
          }
          .ph-mindmap-container .markmap-node > circle:hover {
            fill: #1e293b;
            stroke: #818cf8;
          }
          .ph-mindmap-container .ph-mm-chevron {
            pointer-events: none;
            fill: none;
            stroke: #cbd5e1;
            stroke-width: 1.6px;
            stroke-linecap: round;
            stroke-linejoin: round;
          }
          .ph-mindmap-container .markmap-node > line {
            display: none;
          }
        `}</style>
        <svg
          ref={svgRef}
          className="h-full w-full text-[#f1f5f9]"
        />
      </div>
    </div>
  );
});

const FlashcardsViewer = React.memo(function FlashcardsViewer({
  sourceId,
  cards,
  copy,
  language,
  onProgressSaved,
}: {
  sourceId: string;
  cards: FlashcardItem[];
  copy: StudioCopy;
  language: ArtifactLanguage;
  onProgressSaved?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    const saved = safeStorageGet<{ index?: number }>(flashcardsStorageKey(sourceId, language));
    const restoredIndex =
      saved &&
      typeof saved.index === 'number' &&
      Number.isInteger(saved.index) &&
      saved.index >= 0 &&
      saved.index < cards.length
        ? saved.index
        : 0;
    setIndex(restoredIndex);
    setFlipped(false);
  }, [sourceId, language, cards]);

  if (cards.length === 0) return null;
  const current = cards[Math.min(index, cards.length - 1)];

  const updateIndex = (nextIndex: number) => {
    setIndex(nextIndex);
    setFlipped(false);
    if (safeStorageSet(flashcardsStorageKey(sourceId, language), { index: nextIndex })) {
      onProgressSaved?.();
    }
  };

  const goPrev = () => {
    updateIndex((index - 1 + cards.length) % cards.length);
  };

  const goNext = () => {
    updateIndex((index + 1) % cards.length);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            dir={detectTextDirection(current.tag)}
            className="inline-flex items-center rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--ph-primary-text)]"
          >
            {current.tag}
          </span>
          <span className="text-xs font-medium text-[var(--ph-text-muted)] tabular-nums">
            {index + 1} / {cards.length}
          </span>
        </div>
        <button
          type="button"
          onClick={() => updateIndex(0)}
          className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1 text-xs text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>{copy.resetDeck}</span>
        </button>
      </div>

      <button
        type="button"
        onClick={() => setFlipped((prev) => !prev)}
        aria-pressed={flipped}
        className={`w-full min-h-[240px] rounded-[var(--ph-radius-card)] border p-6 sm:p-8 flex flex-col items-center justify-center text-center gap-4 transition-colors duration-200 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ph-primary)] ${
          flipped
            ? 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]'
            : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] hover:border-[var(--ph-primary-border)]'
        }`}
      >
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ph-primary-text)]">
          {flipped ? copy.cardBack : copy.cardFront}
        </span>
        <p
          dir={detectTextDirection(flipped ? current.back : current.front)}
          className="max-w-2xl text-base sm:text-lg font-medium leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap"
        >
          <BidiText text={flipped ? current.back : current.front} />
        </p>
        <span className="text-xs text-[var(--ph-text-subtle)]">{copy.tapToFlip}</span>
      </button>

      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={goPrev}
          className="inline-flex h-10 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-4 text-sm font-medium text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] cursor-pointer"
        >
          <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
          <span>{copy.prevCard}</span>
        </button>

        <div className="flex-1 h-1.5 rounded-full bg-[var(--ph-border)] overflow-hidden max-w-xs">
          <div
            className="h-full rounded-full bg-[var(--ph-primary)] transition-[width] duration-200"
            style={{ width: `${((index + 1) / cards.length) * 100}%` }}
          />
        </div>

        <button
          type="button"
          onClick={goNext}
          className="inline-flex h-10 items-center gap-1.5 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-4 text-sm font-medium text-white hover:opacity-95 cursor-pointer"
        >
          <span>{copy.nextCard}</span>
          <ChevronRight className="h-4 w-4 rtl:rotate-180" />
        </button>
      </div>
    </div>
  );
});

const QuizRunner = React.memo(function QuizRunner({
  sourceId,
  questions,
  copy,
  language,
  onProgressSaved,
}: {
  sourceId: string;
  questions: QuizQuestion[];
  copy: StudioCopy;
  language: ArtifactLanguage;
  onProgressSaved?: () => void;
}) {
  const [answers, setAnswers] = useState<Record<number, number>>({});

  useEffect(() => {
    const saved = safeStorageGet<{ answers?: Record<string, number> }>(
      quizStorageKey(sourceId, language)
    );
    const restored: Record<number, number> = {};
    if (saved && saved.answers && typeof saved.answers === 'object') {
      for (const [k, v] of Object.entries(saved.answers)) {
        const qIdx = Number(k);
        if (
          Number.isInteger(qIdx) &&
          qIdx >= 0 &&
          qIdx < questions.length &&
          typeof v === 'number' &&
          Number.isInteger(v) &&
          v >= 0 &&
          v < (questions[qIdx]?.options.length ?? 0)
        ) {
          restored[qIdx] = v;
        }
      }
    }
    setAnswers(restored);
  }, [sourceId, language, questions]);

  const handleSelectAnswer = (qIdx: number, oIdx: number) => {
    setAnswers((prev) => {
      const next = { ...prev, [qIdx]: oIdx };
      if (safeStorageSet(quizStorageKey(sourceId, language), { answers: next })) {
        onProgressSaved?.();
      }
      return next;
    });
  };

  const handleResetQuiz = () => {
    setAnswers({});
    safeStorageRemove(quizStorageKey(sourceId, language));
  };

  const answeredCount = Object.keys(answers).length;
  const correctCount = questions.reduce(
    (sum, q, i) => (answers[i] === q.correctIndex ? sum + 1 : sum),
    0
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ph-radius-inner)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <span className="text-[var(--ph-text-muted)]">
            {copy.quizAnswered}:{' '}
            <strong className="text-[var(--ph-text)] tabular-nums">
              {answeredCount} / {questions.length}
            </strong>
          </span>
          <span className="text-[var(--ph-text-muted)]">
            {copy.quizScore}:{' '}
            <strong className="text-[var(--ph-primary-text)] tabular-nums">
              {correctCount} / {answeredCount || questions.length}
            </strong>
          </span>
        </div>
        <button
          type="button"
          onClick={handleResetQuiz}
          disabled={answeredCount === 0}
          className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>{copy.quizReset}</span>
        </button>
      </div>

      <div className="space-y-4">
        {questions.map((q, qIdx) => {
          const selected = answers[qIdx];
          const isAnswered = selected !== undefined;
          const isCorrect = selected === q.correctIndex;
          const questionDir = detectTextDirection(q.question);
          const explanationDir = detectTextDirection(q.explanation);
          const sourceQuoteDir = detectTextDirection(q.sourceQuote);

          return (
            <div
              key={qIdx}
              className="rounded-[var(--ph-radius-inner)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-4 sm:p-5 space-y-3"
            >
              <div dir={questionDir} className="flex items-start gap-2.5">
                <span
                  dir="ltr"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--ph-radius-badge)] bg-[var(--ph-primary-soft)] text-xs font-semibold text-[var(--ph-primary-text)] tabular-nums"
                >
                  {qIdx + 1}
                </span>
                <p className="min-w-0 flex-1 text-start text-sm sm:text-[15px] font-medium text-[var(--ph-text)] leading-relaxed">
                  <BidiText text={q.question} />
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {q.options.map((opt, oIdx) => {
                  const isThisSelected = selected === oIdx;
                  const isThisCorrect = oIdx === q.correctIndex;
                  const optDir = detectTextDirection(opt);

                  let styleClass =
                    'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text)] hover:border-[var(--ph-border-strong)]';
                  if (isAnswered) {
                    if (isThisCorrect) {
                      styleClass =
                        'border-emerald-500/50 bg-emerald-500/10 text-[var(--ph-text)]';
                    } else if (isThisSelected) {
                      styleClass =
                        'border-[var(--ph-danger)]/60 bg-[var(--ph-danger-soft)] text-[var(--ph-text)]';
                    } else {
                      styleClass =
                        'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)] opacity-75';
                    }
                  }

                  return (
                    <button
                      key={oIdx}
                      type="button"
                      disabled={isAnswered}
                      dir={optDir}
                      onClick={() => handleSelectAnswer(qIdx, oIdx)}
                      className={`w-full flex items-center gap-3 rounded-[var(--ph-radius-control)] border px-3.5 py-2.5 text-start text-sm transition-colors ${
                        isAnswered ? 'cursor-default' : 'cursor-pointer'
                      } ${styleClass}`}
                    >
                      <span
                        dir="ltr"
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--ph-radius-badge)] border border-current/20 text-xs font-semibold"
                      >
                        {OPTION_LABELS[oIdx] ?? oIdx + 1}
                      </span>
                      <span className="min-w-0 flex-1 text-start">
                        <BidiText text={opt} />
                      </span>
                      {isAnswered && isThisCorrect ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      ) : null}
                      {isAnswered && isThisSelected && !isThisCorrect ? (
                        <XCircle className="h-4 w-4 shrink-0 text-[var(--ph-danger)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {isAnswered ? (
                <div
                  className={`rounded-[var(--ph-radius-control)] border p-3.5 space-y-2 text-xs sm:text-sm ${
                    isCorrect
                      ? 'border-emerald-500/30 bg-emerald-500/5'
                      : 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]'
                  }`}
                >
                  <p className="font-semibold text-[var(--ph-text)]">{copy.quizExplanation}</p>
                  <p
                    dir={explanationDir}
                    className="text-start text-[var(--ph-text-muted)] leading-relaxed whitespace-pre-wrap"
                  >
                    <BidiText text={q.explanation} />
                  </p>
                  <div className="flex items-start gap-2 pt-2 border-t border-[var(--ph-border)] text-xs text-[var(--ph-text-subtle)]">
                    <Quote className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-[var(--ph-text-muted)]">
                        {copy.quizSourceQuote}:{' '}
                      </span>
                      <bdi dir={sourceQuoteDir} className="italic">
                        &ldquo;<BidiText text={q.sourceQuote} />&rdquo;
                      </bdi>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
});

const SummaryViewer = React.memo(function SummaryViewer({
  summary,
  copy,
  language,
  onRegenerate,
  isRegenerating,
}: {
  summary: SummaryPayload;
  copy: StudioCopy;
  language: ArtifactLanguage;
  onRegenerate: () => void;
  isRegenerating: boolean;
}) {
  return (
    <article className="space-y-4">
      {/* Hook Title + Story Intro */}
      <div className="rounded-[var(--ph-radius-inner)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ph-primary-text)]">
            <Sparkles className="h-3 w-3" />
            <span>{copy.tabSummary}</span>
          </div>
          <button
            type="button"
            disabled={isRegenerating}
            onClick={onRegenerate}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 text-xs font-medium text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRegenerating ? 'animate-spin' : ''}`}
            />
            <span>{copy.regenerate}</span>
          </button>
        </div>
        <h3
          dir={detectTextDirection(summary.hookTitle)}
          className="text-start text-lg sm:text-xl font-bold tracking-tight text-[var(--ph-text)] leading-snug"
        >
          <BidiText text={summary.hookTitle} />
        </h3>
        <p
          dir={detectTextDirection(summary.storyIntro)}
          className="text-start text-sm sm:text-[15px] leading-relaxed text-[var(--ph-text-muted)] whitespace-pre-wrap"
        >
          <BidiText text={summary.storyIntro} />
        </p>
      </div>

      {/* Big Picture Callout */}
      <div className="rounded-[var(--ph-radius-inner)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] p-4 sm:p-5 flex items-start gap-3">
        <Compass className="h-5 w-5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
        <div className="min-w-0 flex-1 space-y-1">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-primary-text)]">
            {copy.summaryBigPicture}
          </h4>
          <p
            dir={detectTextDirection(summary.bigPicture)}
            className="text-start text-sm leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap"
          >
            <BidiText text={summary.bigPicture} />
          </p>
        </div>
      </div>

      {/* Key Takeaways */}
      <div className="rounded-[var(--ph-radius-inner)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-4 sm:p-5 space-y-3">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-muted)]">
          {copy.summaryTakeaways}
        </h4>
        <ul className="space-y-2.5">
          {summary.keyTakeaways.map((point, idx) => (
            <li
              key={idx}
              dir={detectTextDirection(point)}
              className="flex items-start gap-2.5 text-sm text-[var(--ph-text)]"
            >
              <span
                dir="ltr"
                className="inline-flex h-5 w-5 shrink-0 mt-0.5 items-center justify-center rounded-[var(--ph-radius-badge)] bg-[var(--ph-primary-soft)] text-[11px] font-semibold text-[var(--ph-primary-text)] tabular-nums"
              >
                {idx + 1}
              </span>
              <span className="min-w-0 flex-1 text-start leading-relaxed">
                <BidiText text={point} />
              </span>
            </li>
          ))}
        </ul>
      </div>

      {/* Why It Matters for the Exam */}
      <div className="rounded-[var(--ph-radius-inner)] border border-emerald-500/30 bg-emerald-500/5 p-4 sm:p-5 flex items-start gap-3">
        <Lightbulb className="h-5 w-5 shrink-0 mt-0.5 text-emerald-500" />
        <div className="min-w-0 flex-1 space-y-1">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
            {copy.summaryWhyItMatters}
          </h4>
          <p
            dir={detectTextDirection(summary.whyItMatters)}
            className="text-start text-sm leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap"
          >
            <BidiText text={summary.whyItMatters} />
          </p>
        </div>
      </div>
    </article>
  );
});

const SourceUploadForm = React.memo(function SourceUploadForm({
  copy,
  prefill,
  prefillNotice,
  forcePdfTabNonce,
  onSourceSaved,
}: {
  copy: StudioCopy;
  prefill: SourcePrefill | null;
  prefillNotice?: string;
  forcePdfTabNonce?: number;
  onSourceSaved: (sourceId: string) => Promise<void>;
}) {
  const { locale } = useI18n();
  const [inputMode, setInputMode] = useState<'pdf' | 'text'>('pdf');
  const [dragActive, setDragActive] = useState(false);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [titleInput, setTitleInput] = useState('');
  const [moduleInput, setModuleInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!forcePdfTabNonce) return;
    setInputMode('pdf');
    setUploadError(null);
  }, [forcePdfTabNonce]);

  useEffect(() => {
    if (!prefill) return;
    setInputMode('text');
    setTitleInput(prefill.title.slice(0, 200));
    setModuleInput(prefill.moduleName.slice(0, 120));
    setTextInput(prefill.text.slice(0, MAX_TEXT_CHARS));
    setUploadError(null);
    setUploadNotice(prefillNotice ?? null);
  }, [prefill, prefillNotice]);

  const validateAndPickPdf = (file: File | null | undefined) => {
    if (!file) return;
    setUploadError(null);
    setUploadNotice(null);
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      setUploadError(copy.pdfOnlyError);
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setUploadError(copy.pdfSizeError);
      return;
    }
    setPdfFile(file);
    if (!titleInput.trim()) {
      setTitleInput(file.name.replace(/\.pdf$/i, '').slice(0, 200));
    }
  };

  const handleSaveSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    setUploadNotice(null);

    if (inputMode === 'pdf' && !pdfFile) {
      setUploadError(copy.emptyInputError);
      return;
    }
    if (inputMode === 'text' && (!titleInput.trim() || !textInput.trim())) {
      setUploadError(copy.emptyInputError);
      return;
    }

    setUploading(true);
    try {
      let res: Response;
      if (inputMode === 'pdf' && pdfFile) {
        const formData = new FormData();
        formData.append('file', pdfFile);
        if (titleInput.trim()) formData.append('title', titleInput.trim());
        if (moduleInput.trim()) formData.append('moduleName', moduleInput.trim());
        res = await fetch('/api/studio/sources', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          body: formData,
        });
      } else {
        res = await fetch('/api/studio/sources', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            title: titleInput.trim(),
            moduleName: moduleInput.trim() || null,
            text: textInput.trim().slice(0, MAX_TEXT_CHARS),
          }),
        });
      }

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, copy));
      }

      const data = await readJsonSafe<{
        deduplicated: boolean;
        source: {
          id: string;
        };
      }>(res, copy);

      setUploadNotice(data.deduplicated ? copy.deduplicatedNotice : copy.savedSuccess);
      setPdfFile(null);
      setTitleInput('');
      setModuleInput('');
      setTextInput('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      await onSourceSaved(data.source.id);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : copy.genericError);
    } finally {
      setUploading(false);
    }
  };

  return (
    <form onSubmit={handleSaveSource} className="ph-card p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[var(--ph-text)]">{copy.uploadTitle}</h2>
        <div className="inline-flex rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] p-0.5">
          <button
            type="button"
            onClick={() => {
              setInputMode('pdf');
              setUploadError(null);
            }}
            className={`rounded-[var(--ph-radius-badge)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              inputMode === 'pdf'
                ? 'bg-[var(--ph-primary)] text-white'
                : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
            }`}
          >
            {copy.modePdf}
          </button>
          <button
            type="button"
            onClick={() => {
              setInputMode('text');
              setUploadError(null);
            }}
            className={`rounded-[var(--ph-radius-badge)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              inputMode === 'text'
                ? 'bg-[var(--ph-primary)] text-white'
                : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
            }`}
          >
            {copy.modeText}
          </button>
        </div>
      </div>

      {inputMode === 'pdf' ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            validateAndPickPdf(e.dataTransfer.files?.[0]);
          }}
          className={`rounded-[var(--ph-radius-inner)] border border-dashed p-5 text-center transition-colors ${
            dragActive
              ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]'
              : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface)]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => validateAndPickPdf(e.target.files?.[0])}
          />
          <Upload className="mx-auto h-6 w-6 text-[var(--ph-primary-text)] mb-2" />
          <p className="text-sm font-medium text-[var(--ph-text)]">{copy.dropHint}</p>
          <p className="mt-1 text-xs text-[var(--ph-text-subtle)]">{copy.dropSub}</p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-3 text-xs font-medium text-[var(--ph-primary-text)] hover:opacity-90 cursor-pointer"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{copy.selectFile}</span>
          </button>
          {pdfFile ? (
            <p className="mt-2.5 text-xs text-[var(--ph-text-muted)] truncate">
              {copy.selectedFile}: <strong className="text-[var(--ph-text)]">{pdfFile.name}</strong>{' '}
              (<span dir="ltr">{formatSizeMb(pdfFile.size / 1024 / 1024, locale)}</span>)
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--ph-text-muted)]">
            {copy.fieldText}
          </label>
          <textarea
            value={textInput}
            onChange={(e) => setTextInput(e.target.value.slice(0, MAX_TEXT_CHARS))}
            rows={5}
            placeholder={copy.fieldTextPlaceholder}
            className="w-full rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none resize-y"
          />
          <p className="text-end text-[11px] text-[var(--ph-text-subtle)] tabular-nums">
            {formatLocaleInt(textInput.length, locale)} / {formatLocaleInt(MAX_TEXT_CHARS, locale)}{' '}
            {copy.charLimitHint}
          </p>
        </div>
      )}

      <div className="space-y-3">
        <div className="space-y-1">
          <label className="block text-xs font-medium text-[var(--ph-text-muted)]">
            {copy.fieldTitle}
          </label>
          <input
            type="text"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            maxLength={200}
            placeholder={copy.fieldTitlePlaceholder}
            className="w-full min-h-[40px] md:min-h-0 md:h-9 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium text-[var(--ph-text-muted)]">
            {copy.fieldModule}
          </label>
          <input
            type="text"
            value={moduleInput}
            onChange={(e) => setModuleInput(e.target.value)}
            maxLength={120}
            placeholder={copy.fieldModulePlaceholder}
            className="w-full min-h-[40px] md:min-h-0 md:h-9 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none"
          />
        </div>
      </div>

      {uploadError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[var(--ph-radius-control)] border border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{uploadError}</span>
        </div>
      ) : null}

      {uploadNotice ? (
        <div className="flex items-start gap-2 rounded-[var(--ph-radius-control)] border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{uploadNotice}</span>
        </div>
      ) : null}

      <button
        type="submit"
        disabled={uploading}
        className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-4 text-sm font-medium text-white transition-opacity hover:opacity-95 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
      >
        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        <span>{uploading ? copy.savingSource : copy.saveSource}</span>
      </button>
    </form>
  );
});

export function StudyStudioWorkspace({ user }: { user?: ApiUser | null } = {}) {
  const { locale, dir, t } = useI18n();
  const copy = COPY[locale] ?? COPY.fr;

  // Linked Revision Hub resource state
  const [linkedResourceId, setLinkedResourceId] = useState<string | null>(() =>
    readStudioResourceIdFromUrl()
  );
  const [linkedResource, setLinkedResource] = useState<LinkedRevisionResource | null>(null);
  const [loadingLinkedResource, setLoadingLinkedResource] = useState(false);
  const [linkedResourceError, setLinkedResourceError] = useState<string | null>(null);
  const [linkedPreviewOpen, setLinkedPreviewOpen] = useState(false);
  const [sourcePrefill, setSourcePrefill] = useState<SourcePrefill | null>(null);
  const [importingLinkedPdf, setImportingLinkedPdf] = useState(false);
  const [linkedImportError, setLinkedImportError] = useState<{
    code: string;
    message: string;
  } | null>(null);
  const [linkedImportNotice, setLinkedImportNotice] = useState<string | null>(null);
  const [forcePdfTabNonce, setForcePdfTabNonce] = useState(0);
  const uploadPanelRef = useRef<HTMLDivElement | null>(null);

  // Sources state
  const [sources, setSources] = useState<StudySourceSummary[]>([]);
  const [loadingSources, setLoadingSources] = useState(true);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);

  // Generation state (highlighted default: 'mix')
  const [activeTab, setActiveTab] = useState<ArtifactType>('mindmap');
  const [genLanguage, setGenLanguage] = useState<ArtifactLanguage>('mix');
  const [genCount, setGenCount] = useState<number>(10);
  const [genDifficulty, setGenDifficulty] = useState<DifficultyLevel>('medium');
  const [genFocusTopic, setGenFocusTopic] = useState<string>('');
  const [artifactCache, setArtifactCache] = useState<
    Record<string, GenerateResponse<ArtifactPayload>>
  >({});
  const [generatingKey, setGeneratingKey] = useState<string | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [progressSavedVisible, setProgressSavedVisible] = useState(false);
  const [quota, setQuota] = useState<UserQuota | null>(null);
  const [proModalOpen, setProModalOpen] = useState(false);
  const [proModalQuotaReason, setProModalQuotaReason] = useState(false);
  const [loadingStepIdx, setLoadingStepIdx] = useState(0);
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [artifactPubs, setArtifactPubs] = useState<Record<string, ArtifactPublicationRecord[]>>({});
  const prefsHydratedRef = useRef(false);
  const savedTimerRef = useRef<number | null>(null);

  const isAdminUser = Boolean(
    user &&
      (user.role === 'admin' ||
        (Array.isArray(user.permissions) && user.permissions.includes('admin:console')))
  );
  const isUnlimitedPlan = Boolean(quota && (quota.isPro || quota.plan === 'pro' || quota.isAdmin));

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            user?: {
              role?: string;
              plan?: 'free' | 'pro';
              tier?: 'free' | 'pro';
              isPro?: boolean;
              isAdmin?: boolean;
              proExpiresAt?: string | null;
              dailyAiUsed?: number;
              usedToday?: number;
              dailyAiLimit?: number | null;
              dailyLimit?: number | null;
              remainingToday?: number | null;
              resetsAt?: string;
            } | null;
          } | null
        ) => {
          if (!active || !data?.user) return;
          const u = data.user;
          const isPro = Boolean(u.isPro ?? u.plan === 'pro');
          const isAdmin = Boolean(u.isAdmin ?? u.role === 'admin');
          const used = Number(u.usedToday ?? u.dailyAiUsed ?? 0);
          const limit = u.dailyLimit !== undefined
            ? u.dailyLimit
            : u.dailyAiLimit !== undefined
              ? u.dailyAiLimit
              : isPro || isAdmin
                ? null
                : 10;
          setQuota({
            plan: isPro ? 'pro' : 'free',
            tier: isPro ? 'pro' : 'free',
            isPro,
            isAdmin,
            proExpiresAt: u.proExpiresAt ?? null,
            dailyAiUsed: used,
            usedToday: used,
            dailyAiLimit: limit,
            dailyLimit: limit,
            remainingToday: u.remainingToday === undefined ? (limit === null ? null : Math.max(0, limit - used)) : u.remainingToday,
            resetsAt: u.resetsAt,
          });
          if (!isPro && !isAdmin) {
            setGenCount((prev) => (prev > 10 ? 10 : prev));
          }
        }
      )
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const triggerProgressSaved = useCallback(() => {
    setProgressSavedVisible(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      setProgressSavedVisible(false);
      savedTimerRef.current = null;
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const saved = safeStorageGet<{
      sourceId?: string | null;
      activeTab?: ArtifactType;
      language?: ArtifactLanguage;
    }>(STUDIO_PREFS_KEY);
    if (saved) {
      if (saved.sourceId && typeof saved.sourceId === 'string') {
        setSelectedSourceId(saved.sourceId);
      }
      if (
        saved.activeTab === 'mindmap' ||
        saved.activeTab === 'flashcards' ||
        saved.activeTab === 'quiz' ||
        saved.activeTab === 'summary'
      ) {
        setActiveTab(saved.activeTab);
      }
      if (
        saved.language === 'mix' ||
        saved.language === 'fr' ||
        saved.language === 'ar' ||
        saved.language === 'en'
      ) {
        setGenLanguage(saved.language);
      }
    }
    prefsHydratedRef.current = true;
  }, []);

  useEffect(() => {
    const onUrlChange = () => {
      const nextId = readStudioResourceIdFromUrl();
      setLinkedResourceId(nextId);
    };
    window.addEventListener('hashchange', onUrlChange);
    window.addEventListener('popstate', onUrlChange);
    return () => {
      window.removeEventListener('hashchange', onUrlChange);
      window.removeEventListener('popstate', onUrlChange);
    };
  }, []);

  useEffect(() => {
    if (!linkedResourceId) {
      setLinkedResource(null);
      setLinkedResourceError(null);
      setLoadingLinkedResource(false);
      return;
    }
    let active = true;
    setLoadingLinkedResource(true);
    setLinkedResourceError(null);
    setLinkedImportError(null);
    setLinkedImportNotice(null);
    fetch(`/api/revision/resources/${encodeURIComponent(linkedResourceId)}`, {
      credentials: 'same-origin',
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(t('studioPhase4.linkedSourceError'));
        }
        return (await res.json()) as LinkedRevisionResource;
      })
      .then((data) => {
        if (!active) return;
        setLinkedResource(data);
        if (isLinkedPdfResource(data)) {
          setForcePdfTabNonce((n) => n + 1);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLinkedResource(null);
        setLinkedResourceError(
          err instanceof Error ? err.message : t('studioPhase4.linkedSourceError')
        );
      })
      .finally(() => {
        if (active) setLoadingLinkedResource(false);
      });
    return () => {
      active = false;
    };
  }, [linkedResourceId, t]);

  const handleUnlinkResource = useCallback(() => {
    setLinkedResourceId(null);
    setLinkedResource(null);
    setLinkedResourceError(null);
    setLinkedImportError(null);
    setLinkedImportNotice(null);
    setLinkedPreviewOpen(false);
    clearStudioResourceIdFromUrl();
  }, []);

  const handleFocusManualPdfUpload = useCallback(() => {
    setForcePdfTabNonce((n) => n + 1);
    uploadPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const handleUseLinkedSummary = useCallback(() => {
    if (!linkedResource || !linkedResource.summary_md?.trim()) return;
    setLinkedImportError(null);
    setSourcePrefill({
      title: linkedResource.title,
      moduleName: localizeModuleName(
        linkedResource.module_name,
        linkedResource.module_name_ar,
        locale
      ),
      text: linkedResource.summary_md.trim(),
      nonce: Date.now(),
    });
  }, [linkedResource, locale]);

  useEffect(() => {
    if (!prefsHydratedRef.current) return;
    if (
      safeStorageSet(STUDIO_PREFS_KEY, {
        sourceId: selectedSourceId,
        activeTab,
        language: genLanguage,
      })
    ) {
      triggerProgressSaved();
    }
  }, [selectedSourceId, activeTab, genLanguage, triggerProgressSaved]);

  const loadSources = useCallback(async () => {
    setLoadingSources(true);
    setSourcesError(null);
    try {
      const res = await fetch('/api/studio/sources', {
        credentials: 'same-origin',
      });
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, copy));
      }
      const data = await readJsonSafe<{ sources: StudySourceSummary[] }>(res, copy);
      const list = Array.isArray(data.sources) ? data.sources : [];
      setSources(list);
      setSelectedSourceId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setSourcesError(err instanceof Error ? err.message : copy.genericError);
    } finally {
      setLoadingSources(false);
    }
  }, [copy]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const handleSourceSaved = useCallback(
    async (sourceId: string) => {
      await loadSources();
      setSelectedSourceId(sourceId);
    },
    [loadSources]
  );

  const handleImportLinkedPdf = useCallback(async () => {
    if (!linkedResource || importingLinkedPdf) return;
    setImportingLinkedPdf(true);
    setLinkedImportError(null);
    setLinkedImportNotice(null);
    setForcePdfTabNonce((n) => n + 1);
    try {
      const res = await fetch('/api/studio/sources/from-revision-resource', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ resourceId: linkedResource.id }),
      });

      if (!res.ok) {
        let code = 'DRIVE_PDF_FETCH_FAILED';
        let serverError = '';
        try {
          const payload = (await res.json()) as { code?: string; error?: string };
          if (payload.code) code = payload.code;
          if (payload.error) serverError = payload.error;
        } catch {
          // Ignore non-JSON body
        }
        const message =
          code === 'DRIVE_PDF_NOT_PUBLIC'
            ? t('studioPhase4.drivePdfErrorNotPublic')
            : code === 'DRIVE_PDF_TOO_LARGE'
              ? t('studioPhase4.drivePdfErrorTooLarge')
              : code === 'DRIVE_PDF_SCANNED_OR_EMPTY'
                ? t('studioPhase4.drivePdfErrorScanned')
                : code === 'DRIVE_IMPORT_RATE_LIMITED'
                  ? t('studioPhase4.linkedImportRateLimit')
                  : code === 'FREE_SOURCE_LIMIT_REACHED' && serverError
                    ? serverError
                    : t('studioPhase4.drivePdfErrorGeneric');
        setLinkedImportError({ code, message });
        return;
      }

      const data = await readJsonSafe<{
        deduplicated: boolean;
        cached: boolean;
        source: {
          id: string;
          textLength: number;
          pageCount?: number | null;
        };
      }>(res, copy);

      const formattedChars = formatLocaleInt(data.source.textLength, locale);
      const pages = data.source.pageCount ?? 0;
      const notice =
        pages > 0
          ? data.cached
            ? t('studioPhase4.drivePdfImportedCachedWithPages', {
                pages: String(pages),
                chars: formattedChars,
              })
            : t('studioPhase4.drivePdfImportedWithPages', {
                pages: String(pages),
                chars: formattedChars,
              })
          : data.cached
            ? t('studioPhase4.drivePdfImportedCached', { chars: formattedChars })
            : t('studioPhase4.drivePdfImportedSuccess', { chars: formattedChars });

      setLinkedImportNotice(notice);
      setGenerateError(null);
      await handleSourceSaved(data.source.id);
    } catch {
      setLinkedImportError({
        code: 'DRIVE_PDF_FETCH_FAILED',
        message: t('studioPhase4.drivePdfErrorGeneric'),
      });
    } finally {
      setImportingLinkedPdf(false);
    }
  }, [linkedResource, importingLinkedPdf, copy, t, handleSourceSaved]);

  const linkedIsPdf = isLinkedPdfResource(linkedResource);

  const selectedSource = useMemo(
    () => sources.find((s) => s.id === selectedSourceId) ?? null,
    [sources, selectedSourceId]
  );

  const cacheKey = (sourceId: string, type: ArtifactType, language: ArtifactLanguage) =>
    `${sourceId}:${type}:${language}`;

  const activeKey = selectedSource ? cacheKey(selectedSource.id, activeTab, genLanguage) : null;
  const activeArtifact = activeKey ? artifactCache[activeKey] ?? null : null;
  const isGeneratingActive = Boolean(activeKey && generatingKey === activeKey);
  const activePublishableArtifactId =
    isAdminUser &&
    activeArtifact &&
    (activeTab === 'quiz' || activeTab === 'summary')
      ? activeArtifact.id
      : null;
  const activeArtifactPublications = activePublishableArtifactId
    ? artifactPubs[activePublishableArtifactId] ?? []
    : [];

  useEffect(() => {
    if (!isAdminUser || !activePublishableArtifactId) return;
    let active = true;
    fetch(
      `/api/admin/studio/artifacts/${encodeURIComponent(activePublishableArtifactId)}/publications`,
      { credentials: 'same-origin' }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { publications?: ArtifactPublicationRecord[] } | null) => {
        if (!active || !data?.publications) return;
        setArtifactPubs((prev) => ({
          ...prev,
          [activePublishableArtifactId]: data.publications ?? [],
        }));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAdminUser, activePublishableArtifactId]);

  useEffect(() => {
    if (!isGeneratingActive) {
      setLoadingStepIdx(0);
      return;
    }
    setLoadingStepIdx(0);
    const interval = window.setInterval(() => {
      setLoadingStepIdx((prev) => (prev + 1) % copy.generatingSteps.length);
    }, 8000);
    return () => window.clearInterval(interval);
  }, [isGeneratingActive, copy.generatingSteps.length]);

  const handleDeleteSource = async (id: string) => {
    if (!window.confirm(copy.deleteConfirm)) return;
    setDeletingId(id);
    setGenerateError(null);
    try {
      const res = await fetch(`/api/studio/sources/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, copy));
      }
      setSources((prev) => {
        const next = prev.filter((s) => s.id !== id);
        if (selectedSourceId === id) {
          setSelectedSourceId(next[0]?.id ?? null);
        }
        return next;
      });
      setArtifactCache((prev) => {
        const next: typeof prev = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!k.startsWith(`${id}:`)) next[k] = v;
        }
        return next;
      });
      safeStorageRemove(flashcardsStorageKey(id, 'fr'));
      safeStorageRemove(flashcardsStorageKey(id, 'ar'));
      safeStorageRemove(flashcardsStorageKey(id, 'en'));
      safeStorageRemove(quizStorageKey(id, 'fr'));
      safeStorageRemove(quizStorageKey(id, 'ar'));
      safeStorageRemove(quizStorageKey(id, 'en'));
    } catch (err) {
      setSourcesError(err instanceof Error ? err.message : copy.genericError);
    } finally {
      setDeletingId(null);
    }
  };

  const handleGenerate = async (
    type: ArtifactType,
    language: ArtifactLanguage = genLanguage,
    options?: { regenerate?: boolean }
  ) => {
    if (!selectedSource) return;
    const key = cacheKey(selectedSource.id, type, language);
    const shouldRegenerate = Boolean(options?.regenerate);
    setActiveTab(type);
    setGenerateError(null);

    if (!shouldRegenerate && artifactCache[key]) {
      return;
    }

    const bodyPayload: Record<string, unknown> = {
      type,
      language,
      explanationLang: language,
    };
    if (linkedResource) {
      bodyPayload.resourceContext = {
        id: linkedResource.id,
        title: linkedResource.title,
        moduleName: linkedResource.module_name,
        type: linkedResource.type,
        fileFormat: linkedResource.file_format,
        summaryMd: linkedResource.summary_md?.slice(0, 12_000) ?? null,
        isScanned: linkedResource.is_scanned,
      };
    }
    if (type === 'flashcards' || type === 'quiz') {
      bodyPayload.count = genCount;
      bodyPayload.difficulty = genDifficulty;
      const trimmedTopic = genFocusTopic.trim();
      if (trimmedTopic) {
        bodyPayload.focusTopic = trimmedTopic;
      }
    }
    if (shouldRegenerate) {
      bodyPayload.regenerate = true;
    }

    setGeneratingKey(key);
    try {
      const res = await fetch(
        `/api/studio/sources/${encodeURIComponent(selectedSource.id)}/generate`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify(bodyPayload),
        }
      );

      if (!res.ok) {
        let errCode: string | undefined;
        try {
          const errPayload = (await res.clone().json()) as { code?: string; usage?: UserQuota };
          errCode = errPayload.code;
          if (errPayload.usage) {
            setQuota((prev) => ({
              ...errPayload.usage!,
              isAdmin: errPayload.usage!.isAdmin ?? prev?.isAdmin,
            }));
          }
        } catch {
          // Ignore non-JSON error body
        }
        if (
          res.status === 429 &&
          (errCode === 'STUDIO_DAILY_QUOTA_REACHED' || errCode === 'FREE_DAILY_AI_LIMIT_REACHED')
        ) {
          setProModalQuotaReason(true);
          setProModalOpen(true);
        }
        throw new Error(await readErrorMessage(res, copy));
      }

      const data = await readJsonSafe<GenerateResponse<ArtifactPayload>>(res, copy);
      if (data.usage) {
        setQuota((prev) => ({ ...data.usage!, isAdmin: prev?.isAdmin }));
      }
      if (!data.cached) {
        if (type === 'flashcards') {
          safeStorageRemove(flashcardsStorageKey(selectedSource.id, language));
        } else if (type === 'quiz') {
          safeStorageRemove(quizStorageKey(selectedSource.id, language));
        }
      }
      setArtifactCache((prev) => ({ ...prev, [key]: data }));

      setSources((prev) =>
        prev.map((s) => {
          if (s.id !== selectedSource.id) return s;
          const hasType = s.artifactTypes.includes(type);
          const hasMeta = s.artifacts.some((a) => a.type === type && a.language === language);
          return {
            ...s,
            artifactTypes: hasType ? s.artifactTypes : [...s.artifactTypes, type],
            artifacts: hasMeta
              ? s.artifacts
              : [
                  ...s.artifacts,
                  { id: data.id, type, language, createdAt: data.createdAt },
                ],
          };
        })
      );
    } catch (err) {
      setGenerateError(err instanceof Error ? err.message : copy.genericError);
    } finally {
      setGeneratingKey((prev) => (prev === key ? null : prev));
    }
  };

  const hasCachedMeta = (source: StudySourceSummary, type: ArtifactType, lang: ArtifactLanguage) =>
    source.artifacts.some((a) => a.type === type && a.language === lang);

  return (
    <div dir={dir} className="space-y-6">
      {/* Hero Banner */}
      <section className="ph-hero-surface relative overflow-hidden rounded-[var(--ph-radius-card)] border border-[var(--ph-border)] p-6 sm:p-8">
        <div className="relative z-10 max-w-3xl space-y-2.5">
          <div className="inline-flex items-center gap-2 rounded-[var(--ph-radius-badge)] border border-white/25 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white">
            <Sparkles className="h-3.5 w-3.5" />
            <span>{copy.eyebrow}</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {copy.title}
          </h1>
          <p className="text-sm sm:text-[15px] leading-relaxed text-white/90">
            {copy.subtitle}
          </p>
        </div>
      </section>

      {/* Linked Revision Hub Resource Banner */}
      {linkedResourceId ? (
        <div className="ph-card p-4 sm:p-5 border-[var(--ph-primary-border)] bg-[var(--ph-surface)] space-y-3">
          {loadingLinkedResource ? (
            <div className="flex items-center gap-2 text-sm text-[var(--ph-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t('studioPhase4.linkedSourceLoading')}</span>
            </div>
          ) : linkedResourceError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--ph-danger)]">
              <span className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{linkedResourceError}</span>
              </span>
              <button
                type="button"
                onClick={handleUnlinkResource}
                className="inline-flex items-center gap-1 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] px-2.5 py-1 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                <span>{t('studioPhase4.linkedUnlinkBtn')}</span>
              </button>
            </div>
          ) : linkedResource ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                    <span className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2 py-0.5 text-[var(--ph-primary-text)]">
                      <Link2 className="h-3 w-3" />
                      <span>{t('studioPhase4.linkedSourceBadge')}</span>
                    </span>
                    <span className="rounded px-1.5 py-0.5 border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]">
                      {localizeResourceType(linkedResource.type, locale)}
                    </span>
                    <span className="rounded px-1.5 py-0.5 border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)] uppercase">
                      {formatResourceFormatLabel(linkedResource.file_format, locale)}
                    </span>
                    {linkedResource.file_size_mb !== null ? (
                      <span
                        dir="ltr"
                        className="rounded px-1.5 py-0.5 border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]"
                      >
                        {formatSizeMb(linkedResource.file_size_mb, locale)}
                      </span>
                    ) : null}
                    {linkedResource.is_scanned ? (
                      <span className="rounded px-1.5 py-0.5 border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                        {t('studioPhase4.linkedScanBadge')}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm font-semibold text-[var(--ph-text)]">
                    <span>
                      {localizeModuleName(
                        linkedResource.module_name,
                        linkedResource.module_name_ar,
                        locale
                      )}
                    </span>
                    <span className="mx-1.5 text-[var(--ph-text-subtle)]">—</span>
                    <span
                      dir={detectTextDirection(
                        linkedResource.title,
                        locale === 'ar' ? 'rtl' : 'ltr'
                      )}
                    >
                      <BidiText text={linkedResource.title} />
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {linkedIsPdf ? (
                    <button
                      type="button"
                      disabled={importingLinkedPdf}
                      onClick={() => void handleImportLinkedPdf()}
                      className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-3 text-xs font-medium text-white hover:opacity-95 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {importingLinkedPdf ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>
                        {importingLinkedPdf
                          ? t('studioPhase4.importingDrivePdfBtn')
                          : t('studioPhase4.importDrivePdfBtn')}
                      </span>
                    </button>
                  ) : null}
                  {linkedResource.preview_url ? (
                    <button
                      type="button"
                      onClick={() => setLinkedPreviewOpen(true)}
                      className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 text-xs font-medium text-[var(--ph-primary-text)] hover:opacity-90 cursor-pointer"
                    >
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                      <span>{t('studioPhase4.linkedPreviewBtn')}</span>
                    </button>
                  ) : null}
                  <a
                    href={linkedResource.view_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] px-2.5 text-xs font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface)] transition-colors"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    <span>{t('studioPhase4.linkedOpenDriveBtn')}</span>
                  </a>
                  {linkedResource.summary_md?.trim() ? (
                    <button
                      type="button"
                      onClick={handleUseLinkedSummary}
                      className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 text-xs font-medium text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span>{t('studioPhase4.useShortSnippetBtn')}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={handleUnlinkResource}
                    className="inline-flex min-h-[40px] sm:min-h-0 sm:h-8 items-center gap-1 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] px-2.5 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer"
                    aria-label={t('studioPhase4.linkedUnlinkBtn')}
                  >
                    <X className="h-3.5 w-3.5 shrink-0" />
                    <span>{t('studioPhase4.linkedUnlinkBtn')}</span>
                  </button>
                </div>
              </div>

              {linkedImportNotice ? (
                <div className="flex items-start gap-2 rounded-[var(--ph-radius-control)] border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{linkedImportNotice}</span>
                </div>
              ) : null}

              {linkedImportError ? (
                <div
                  role="alert"
                  className="rounded-[var(--ph-radius-control)] border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 space-y-2 text-xs text-amber-900 dark:text-amber-100"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <p className="leading-relaxed">{linkedImportError.message}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 ps-6">
                    <a
                      href={linkedResource.view_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[36px] sm:min-h-0 sm:h-7 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-amber-500/40 bg-[var(--ph-surface-elevated)] px-2.5 font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface)]"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      <span>{t('studioPhase4.linkedOpenDriveBtn')}</span>
                    </a>
                    <button
                      type="button"
                      onClick={handleFocusManualPdfUpload}
                      className="inline-flex min-h-[36px] sm:min-h-0 sm:h-7 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-amber-500/40 bg-[var(--ph-surface-elevated)] px-2.5 font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface)] cursor-pointer"
                    >
                      <Upload className="h-3 w-3 shrink-0" />
                      <span>{t('studioPhase4.drivePdfErrorUploadManualBtn')}</span>
                    </button>
                    {linkedResource.summary_md?.trim() ? (
                      <button
                        type="button"
                        onClick={handleUseLinkedSummary}
                        className="inline-flex min-h-[36px] sm:min-h-0 sm:h-7 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer"
                      >
                        <FileText className="h-3 w-3 shrink-0" />
                        <span>{t('studioPhase4.useShortSnippetBtn')}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {!linkedImportNotice && !linkedImportError ? (
                linkedIsPdf ? (
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('studioPhase4.drivePdfReadyHint')}
                  </p>
                ) : linkedResource.is_scanned || !linkedResource.summary_md?.trim() ? (
                  <div className="flex items-start gap-2 rounded-[var(--ph-radius-control)] border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">
                      {t('studioPhase4.linkedScannedOrEmptyHint')}{' '}
                      <a
                        href={linkedResource.view_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline font-semibold"
                      >
                        {t('studioPhase4.linkedOpenDriveBtn')}
                      </a>
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('studioPhase4.linkedUsingContextHint')}
                  </p>
                )
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left column: Upload + Saved Sources */}
        <aside className="lg:col-span-4 space-y-5">
          {/* Upload Panel */}
          <div ref={uploadPanelRef}>
            <SourceUploadForm
              copy={copy}
              prefill={sourcePrefill}
              prefillNotice={t('studioPhase4.linkedShortSnippetAppliedNotice')}
              forcePdfTabNonce={forcePdfTabNonce}
              onSourceSaved={handleSourceSaved}
            />
          </div>

          {/* Saved Sources List */}
          <div className="ph-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--ph-text)]">{copy.sourcesTitle}</h2>
              <span className="text-xs text-[var(--ph-text-subtle)] tabular-nums">{sources.length}</span>
            </div>

            {loadingSources ? (
              <div className="flex items-center gap-2 py-6 justify-center text-sm text-[var(--ph-text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{copy.loadingSources}</span>
              </div>
            ) : sourcesError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--ph-radius-control)] border border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{sourcesError}</span>
              </div>
            ) : sources.length === 0 ? (
              <p className="py-6 text-center text-xs leading-relaxed text-[var(--ph-text-subtle)]">
                {copy.sourcesEmpty}
              </p>
            ) : (
              <ul className="space-y-2">
                {sources.map((src) => {
                  const isSelected = src.id === selectedSourceId;
                  return (
                    <li
                      key={src.id}
                      className={`group flex items-start gap-2 rounded-[var(--ph-radius-inner)] border p-3 transition-colors ${
                        isSelected
                          ? 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]'
                          : 'border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-border-strong)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedSourceId(src.id);
                          setGenerateError(null);
                        }}
                        className="flex-1 min-w-0 text-start space-y-1 cursor-pointer"
                      >
                        <p className="truncate text-sm font-medium text-[var(--ph-text)]">
                          {src.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--ph-text-subtle)]">
                          {src.sourceType === 'pdf' ? (
                            <span
                              dir="ltr"
                              className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--ph-primary-text)]"
                            >
                              <FileText className="h-2.5 w-2.5 shrink-0" />
                              <span>{t('studioPhase4.sourcePdfBadge')}</span>
                            </span>
                          ) : null}
                          {src.moduleName ? <span className="truncate">{src.moduleName}</span> : null}
                          {src.pageCount && src.pageCount > 0 ? (
                            <span dir="ltr" className="tabular-nums">
                              {t('studioPhase4.sourcePagesShort', { count: String(src.pageCount) })}
                            </span>
                          ) : null}
                          <span dir="ltr" className="tabular-nums">
                            {formatLocaleInt(src.textLength, locale)} {copy.chars}
                          </span>
                          <span>{formatCompactDate(src.createdAt, locale)}</span>
                        </div>
                        {src.artifactTypes.length > 0 ? (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {src.artifactTypes.map((type) => (
                              <span
                                key={type}
                                className="inline-flex rounded-[var(--ph-radius-badge)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ph-text-muted)]"
                              >
                                {type === 'mindmap'
                                  ? copy.tabMindmap
                                  : type === 'flashcards'
                                    ? copy.tabFlashcards
                                    : type === 'quiz'
                                      ? copy.tabQuiz
                                      : copy.tabSummary}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteSource(src.id)}
                        disabled={deletingId === src.id}
                        aria-label={copy.deleteLabel}
                        title={copy.deleteLabel}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--ph-radius-control)] text-[var(--ph-text-subtle)] hover:bg-[var(--ph-danger-soft)] hover:text-[var(--ph-danger)] disabled:opacity-50 cursor-pointer"
                      >
                        {deletingId === src.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* Right column: Workspace */}
        <section className="lg:col-span-8 space-y-4">
          {!selectedSource ? (
            <div className="ph-card p-10 flex flex-col items-center justify-center text-center gap-3">
              <BookOpen className="h-8 w-8 text-[var(--ph-text-subtle)]" />
              <h2 className="text-base font-semibold text-[var(--ph-text)]">
                {copy.noSourceSelected}
              </h2>
              <p className="max-w-md text-sm text-[var(--ph-text-muted)]">
                {copy.noSourceSelectedSub}
              </p>
            </div>
          ) : (
            <div className="ph-card p-5 sm:p-6 space-y-5">
              {/* Selected Source Header & Controls */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--ph-border)]">
                <div className="min-w-0 space-y-1">
                  <h2 className="truncate text-lg font-semibold text-[var(--ph-text)]">
                    {selectedSource.title}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ph-text-subtle)]">
                    {selectedSource.sourceType === 'pdf' ? (
                      <span
                        dir="ltr"
                        className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2 py-0.5 text-[11px] font-semibold uppercase text-[var(--ph-primary-text)]"
                      >
                        <FileText className="h-3 w-3 shrink-0" />
                        <span>{t('studioPhase4.sourcePdfBadge')}</span>
                      </span>
                    ) : null}
                    {selectedSource.moduleName ? <span>{selectedSource.moduleName}</span> : null}
                    {selectedSource.pageCount && selectedSource.pageCount > 0 ? (
                      <span dir="ltr" className="tabular-nums">
                        {t('studioPhase4.sourcePagesShort', {
                          count: String(selectedSource.pageCount),
                        })}
                      </span>
                    ) : null}
                    <span dir="ltr" className="tabular-nums">
                      {formatLocaleInt(selectedSource.textLength, locale)} {copy.chars}
                    </span>
                    {selectedSource.textLength >= 1000 ? (
                      <span className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        <span>{t('studioPhase4.sourceQualityOptimal')}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                        <AlertCircle className="h-3 w-3 shrink-0" />
                        <span>{t('studioPhase4.sourceQualityShortBadge')}</span>
                      </span>
                    )}
                  </div>
                  {selectedSource.textLength < 1000 ? (
                    <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                      {t('studioPhase4.sourceQualityShortHint')}
                    </p>
                  ) : null}
                </div>

                {/* Quota Badge + Mix / FR / AR / EN Toggle */}
                <div className="flex flex-col sm:items-end gap-1.5 shrink-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {quota ? (
                      isUnlimitedPlan ? (
                        <span className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-badge)] border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                          <Crown className="h-3 w-3 shrink-0" />
                          <span>
                            {quota.isAdmin ? t('pro.studioAdminBadge') : t('pro.studioProBadge')}
                          </span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setProModalQuotaReason(false);
                            setProModalOpen(true);
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-[var(--ph-radius-badge)] border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                            quota.dailyAiLimit !== null && quota.dailyAiUsed >= quota.dailyAiLimit
                              ? 'border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] text-[var(--ph-danger)] hover:opacity-90'
                              : 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]/60 text-[var(--ph-primary-text)] hover:bg-[var(--ph-primary-soft)]'
                          }`}
                        >
                          <Sparkles className="h-3 w-3 shrink-0" />
                          <span dir="ltr" className="tabular-nums">
                            {quota.usedToday ?? quota.dailyAiUsed} / {quota.dailyLimit ?? quota.dailyAiLimit ?? 10}
                          </span>
                          <span>· {t('pro.upgradeShort')}</span>
                        </button>
                      )
                    ) : null}
                    <span className="text-xs text-[var(--ph-text-muted)]">{copy.langToggleLabel}</span>
                    <div
                      translate="no"
                      dir="ltr"
                      className="notranslate inline-flex rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] p-0.5"
                    >
                      {(['mix', 'fr', 'ar', 'en'] as const).map((lang) => (
                        <button
                          key={lang}
                          type="button"
                          onClick={() => {
                            setGenLanguage(lang);
                            setGenerateError(null);
                          }}
                          className={`min-w-[40px] rounded-[var(--ph-radius-badge)] px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                            genLanguage === lang
                              ? lang === 'mix'
                                ? 'bg-[var(--ph-primary)] text-white ring-1 ring-[var(--ph-primary)]/40'
                                : 'bg-[var(--ph-primary)] text-white'
                              : lang === 'mix'
                                ? 'text-[var(--ph-primary-text)] bg-[var(--ph-primary-soft)]/60 hover:bg-[var(--ph-primary-soft)]'
                                : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                          }`}
                        >
                          {lang === 'mix' ? t('studioPhase4.modeMixLabel') : lang.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--ph-text-subtle)]">
                    {genLanguage === 'mix'
                      ? t('studioPhase4.modeMixHint')
                      : genLanguage === 'fr'
                        ? t('studioPhase4.modeFrHint')
                        : genLanguage === 'ar'
                          ? t('studioPhase4.modeArHint')
                          : t('studioPhase4.modeEnHint')}
                  </p>
                </div>
              </div>

              {/* Action Bar / Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: 'mindmap' as const, label: copy.tabMindmap, Icon: Network },
                      { id: 'flashcards' as const, label: copy.tabFlashcards, Icon: Layers },
                      { id: 'quiz' as const, label: copy.tabQuiz, Icon: CheckCircle2 },
                      { id: 'summary' as const, label: copy.tabSummary, Icon: Sparkles },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const isActive = activeTab === id;
                    const cached =
                      Boolean(artifactCache[cacheKey(selectedSource.id, id, genLanguage)]) ||
                      hasCachedMeta(selectedSource, id, genLanguage);
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setActiveTab(id);
                          setGenerateError(null);
                        }}
                        className={`inline-flex h-9 items-center gap-2 rounded-[var(--ph-radius-control)] border px-3.5 text-sm font-medium transition-colors cursor-pointer ${
                          isActive
                            ? 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]'
                            : 'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)]'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{label}</span>
                        {cached ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {progressSavedVisible ? (
                    <span className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" />
                      <span>{copy.progressSaved}</span>
                    </span>
                  ) : null}
                  {activeArtifact ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-[var(--ph-radius-badge)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--ph-text-muted)]">
                        {activeArtifact.cached ? copy.cachedBadge : copy.freshBadge}
                      </span>
                      {isAdminUser && (activeTab === 'quiz' || activeTab === 'summary') ? (
                        <>
                          {activeArtifactPublications.length > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-[var(--ph-radius-badge)] border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              <span>{t('studioPublish.alreadyPublishedBadge')}</span>
                            </span>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => setPublishModalOpen(true)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-2.5 text-xs font-medium text-white transition-opacity hover:opacity-95 cursor-pointer"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>{t('studioPublish.publishBtn')}</span>
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        disabled={isGeneratingActive}
                        onClick={() =>
                          void handleGenerate(activeTab, genLanguage, { regenerate: true })
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 text-xs font-medium text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isGeneratingActive ? 'animate-spin' : ''}`}
                        />
                        <span>{copy.regenerate}</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={isGeneratingActive}
                      onClick={() => void handleGenerate(activeTab, genLanguage)}
                      className="inline-flex h-9 items-center gap-2 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-4 text-sm font-medium text-white transition-opacity hover:opacity-95 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {isGeneratingActive ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Sparkles className="h-4 w-4" />
                      )}
                      <span>{isGeneratingActive ? copy.regenerating : copy.generate}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Custom Generation Settings Bar (Quiz & Flashcards) */}
              {activeTab === 'quiz' || activeTab === 'flashcards' ? (
                <div className="rounded-[var(--ph-radius-inner)] border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5 space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ph-text-muted)]">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--ph-primary-text)]" />
                    <span>{copy.settingsTitle}</span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    {/* Count selector */}
                    <div className="md:col-span-4 space-y-1">
                      <span className="block text-[11px] font-medium text-[var(--ph-text-subtle)]">
                        {copy.settingsCount}
                      </span>
                      <div className="inline-flex w-full rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5">
                        {([5, 10, 15, 20] as const).map((val) => {
                          const locked = quota !== null && !isUnlimitedPlan && val > 10;
                          return (
                            <button
                              key={val}
                              type="button"
                              disabled={locked}
                              title={locked ? copy.quotaCountProHint : undefined}
                              onClick={() => setGenCount(val)}
                              className={`flex-1 rounded-[var(--ph-radius-badge)] py-1 text-xs font-semibold tabular-nums transition-colors ${
                                locked
                                  ? 'opacity-45 cursor-not-allowed text-[var(--ph-text-subtle)]'
                                  : genCount === val
                                    ? 'bg-[var(--ph-primary)] text-white cursor-pointer'
                                    : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer'
                              }`}
                            >
                              {val}
                              {locked ? ' ★' : ''}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Difficulty selector */}
                    <div className="md:col-span-4 space-y-1">
                      <span className="block text-[11px] font-medium text-[var(--ph-text-subtle)]">
                        {copy.settingsDifficulty}
                      </span>
                      <div className="inline-flex w-full rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5">
                        {(
                          [
                            { id: 'easy' as const, label: copy.difficultyEasy },
                            { id: 'medium' as const, label: copy.difficultyMedium },
                            { id: 'hard' as const, label: copy.difficultyHard },
                          ] as const
                        ).map(({ id, label }) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setGenDifficulty(id)}
                            className={`flex-1 rounded-[var(--ph-radius-badge)] px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                              genDifficulty === id
                                ? 'bg-[var(--ph-primary)] text-white'
                                : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Focus / Topic input */}
                    <div className="md:col-span-4 space-y-1">
                      <label
                        htmlFor="studio-focus-topic"
                        className="block text-[11px] font-medium text-[var(--ph-text-subtle)]"
                      >
                        {copy.settingsFocus}
                      </label>
                      <input
                        id="studio-focus-topic"
                        type="text"
                        value={genFocusTopic}
                        onChange={(e) => setGenFocusTopic(e.target.value.slice(0, 200))}
                        maxLength={200}
                        placeholder={copy.settingsFocusPlaceholder}
                        className="w-full min-h-[40px] md:min-h-0 md:h-8 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-2.5 text-base md:text-xs text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              ) : null}

              {generateError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-[var(--ph-radius-inner)] border border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] p-3.5 text-sm text-[var(--ph-danger)]"
                >
                  <AlertCircle className="h-4.5 w-4.5 shrink-0 mt-0.5" />
                  <span>{generateError}</span>
                </div>
              ) : null}

              {/* Tab Content Area */}
              {isGeneratingActive ? (
                <div className="min-h-[260px] rounded-[var(--ph-radius-inner)] border border-[var(--ph-border)] bg-[var(--ph-surface)] flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <Loader2 className="h-7 w-7 animate-spin text-[var(--ph-primary-text)]" />
                  <p className="max-w-md text-sm font-medium text-[var(--ph-text)] transition-opacity duration-300">
                    {copy.generatingSteps[loadingStepIdx] ?? copy.generating}
                  </p>
                  <p className="text-xs text-[var(--ph-text-subtle)]">{copy.generating}</p>
                </div>
              ) : !activeArtifact ? (
                <div className="min-h-[260px] rounded-[var(--ph-radius-inner)] border border-dashed border-[var(--ph-border-strong)] bg-[var(--ph-surface)] flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <Sparkles className="h-7 w-7 text-[var(--ph-primary-text)]" />
                  <p className="max-w-md text-sm text-[var(--ph-text-muted)]">
                    {copy.emptyArtifactHint}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleGenerate(activeTab, genLanguage)}
                    className="inline-flex h-9 items-center gap-2 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-4 text-sm font-medium text-white hover:opacity-95 cursor-pointer"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>{copy.generate}</span>
                  </button>
                </div>
              ) : (
                <>
                  {activeTab === 'mindmap' ? (
                    <MindmapViewer
                      title={(activeArtifact.payload as MindmapPayload).title}
                      markdown={(activeArtifact.payload as MindmapPayload).markdown}
                      copy={copy}
                    />
                  ) : activeTab === 'flashcards' ? (
                    <FlashcardsViewer
                      sourceId={selectedSource.id}
                      cards={(activeArtifact.payload as FlashcardsPayload).cards}
                      copy={copy}
                      language={activeArtifact.language}
                      onProgressSaved={triggerProgressSaved}
                    />
                  ) : activeTab === 'quiz' ? (
                    <QuizRunner
                      sourceId={selectedSource.id}
                      questions={(activeArtifact.payload as QuizPayload).questions}
                      copy={copy}
                      language={activeArtifact.language}
                      onProgressSaved={triggerProgressSaved}
                    />
                  ) : (
                    <SummaryViewer
                      summary={activeArtifact.payload as SummaryPayload}
                      copy={copy}
                      language={activeArtifact.language}
                      onRegenerate={() =>
                        void handleGenerate('summary', genLanguage, { regenerate: true })
                      }
                      isRegenerating={isGeneratingActive}
                    />
                  )}
                  <p className="flex items-start gap-2 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-[11px] leading-relaxed text-[var(--ph-text-subtle)]">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-text-subtle)]" />
                    <span>{copy.disclaimerText}</span>
                  </p>
                </>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Pro Upgrade Modal */}
      <ProUpgradeModal
        open={proModalOpen}
        onOpenChange={(nextOpen) => {
          setProModalOpen(nextOpen);
          if (!nextOpen) setProModalQuotaReason(false);
        }}
        user={user ?? null}
        quotaReason={proModalQuotaReason}
        onStatusUpdated={(subStatus: SubscriptionStatusResponse) => {
          setQuota({
            plan: subStatus.isPro ? 'pro' : 'free',
            tier: subStatus.tier,
            isPro: subStatus.isPro,
            isAdmin: subStatus.isAdmin,
            proExpiresAt: subStatus.proExpiresAt,
            dailyAiUsed: subStatus.usedToday,
            usedToday: subStatus.usedToday,
            dailyAiLimit: subStatus.dailyLimit,
            dailyLimit: subStatus.dailyLimit,
            remainingToday: subStatus.remainingToday,
            resetsAt: subStatus.resetsAt,
          });
        }}
      />

      {/* Admin-only Publish to Chapter Modal */}
      {isAdminUser && activePublishableArtifactId && activeArtifact ? (
        <StudioPublishModal
          open={publishModalOpen}
          onOpenChange={setPublishModalOpen}
          artifactId={activePublishableArtifactId}
          kind={activeTab === 'summary' ? 'summary' : 'quiz'}
          language={activeArtifact.language}
          quizQuestions={
            activeTab === 'quiz'
              ? (activeArtifact.payload as QuizPayload).questions
              : undefined
          }
          summaryPayload={
            activeTab === 'summary'
              ? (activeArtifact.payload as SummaryPayload)
              : undefined
          }
          linkedResource={linkedResource}
          existingPublications={activeArtifactPublications}
          onPublished={(nextPubs) => {
            setArtifactPubs((prev) => ({
              ...prev,
              [activePublishableArtifactId]: nextPubs,
            }));
          }}
        />
      ) : null}

      {/* Linked Resource Preview Modal */}
      <Dialog open={linkedPreviewOpen} onOpenChange={setLinkedPreviewOpen}>
        <DialogContent
          title={linkedResource?.title ?? t('studioPhase4.linkedPreviewFallbackTitle')}
          className="max-w-5xl"
        >
          {linkedResource ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--ph-border)]">
                <a
                  href={linkedResource.view_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-95"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{t('studioPhase4.linkedOpenDriveBtn')}</span>
                </a>
                <span className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('studioPhase4.linkedPreviewMobileHint')}
                </span>
              </div>
              {linkedResource.preview_url ? (
                <iframe
                  title={linkedResource.title}
                  src={linkedResource.preview_url}
                  className="w-full h-[65dvh] rounded-lg border border-[var(--ph-border)] bg-white"
                  sandbox="allow-scripts allow-same-origin allow-popups"
                  allow="autoplay"
                />
              ) : (
                <div className="rounded-lg border border-[var(--ph-border)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                  {t('studioPhase4.linkedPreviewUnavailable')}
                </div>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

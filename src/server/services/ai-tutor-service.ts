import { GoogleGenAI } from '@google/genai';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import type { AppDatabase } from '../db/client';
import {
  chapters,
  curriculumResources,
  documentPages,
  documents,
  modules,
  questionOptions,
  questions,
} from '../db/schema';
import type { OptionLabel, QuestionType } from './scoring-service';
import { hasMissingDiagramMarker } from '../../lib/questionDiagramHelpers';
import { detectMissingVisualOrContext } from '../../lib/questionSourceExtractor';
import { resolveSourcePagesForQuestions } from './source-page-service';

export const AI_TUTOR_MODEL = 'gemini-4-hydrogen';

export class AiTutorError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly code: string = 'AI_TUTOR_ERROR'
  ) {
    super(message);
  }
}

export interface AiSolveResponseDto {
  questionId: string;
  solution: string;
  cached: boolean;
  updatedAt: string;
  hasOfficialCorrige: boolean;
  groundedResourcesCount: number;
  groundedDocumentsCount: number;
  groundedExamplesCount: number;
  model: string;
}

export type AiInputPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mime_type: string };

export type AiInteractionRunner = (params: {
  model: string;
  system_instruction: string;
  input: string | AiInputPart[];
}) => Promise<string>;

export interface AiChatMessageDto {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiFollowUpResponseDto {
  questionId: string;
  reply: string;
  model: string;
  groundedResourcesCount: number;
  groundedDocumentsCount: number;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_DATA_URL_LENGTH = 2_800_000;

export function parseStudentImageDataUrl(
  dataUrl: string | null | undefined
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; data: string } | null {
  if (!dataUrl || !dataUrl.trim()) return null;
  const trimmed = dataUrl.trim();
  if (trimmed.length > MAX_IMAGE_DATA_URL_LENGTH) {
    throw new AiTutorError(
      'Image trop volumineuse (maximum ~2 Mo). Compressez ou redessinez le croquis.',
      400,
      'IMAGE_TOO_LARGE'
    );
  }
  const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new AiTutorError(
      'Format image invalide. Utilisez PNG, JPEG ou WebP.',
      400,
      'INVALID_IMAGE_FORMAT'
    );
  }
  const rawMime = match[1]!.toLowerCase();
  const mimeType = (rawMime === 'image/jpg' ? 'image/jpeg' : rawMime) as
    | 'image/png'
    | 'image/jpeg'
    | 'image/webp';
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    throw new AiTutorError(
      'Type image non pris en charge.',
      400,
      'INVALID_IMAGE_FORMAT'
    );
  }
  const cleanBase64 = match[2]!.replace(/\s+/g, '');
  if (cleanBase64.length < 32) {
    throw new AiTutorError('Image vide ou corrompue.', 400, 'INVALID_IMAGE_FORMAT');
  }
  return { mimeType, data: cleanBase64 };
}

function normalizeSearchTokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9\u0600-\u06ff]+/i)
    .filter((token) => token.length >= 4)
    .slice(0, 12);
}

function scoreExcerptRelevance(text: string, tokens: ReadonlyArray<string>): number {
  if (!text || tokens.length === 0) return 0;
  const lower = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  let hits = 0;
  for (const t of tokens) {
    if (lower.includes(t)) hits += 1;
  }
  return hits;
}

export function buildAiTutorPromptContext(input: {
  question: {
    id: string;
    questionType: QuestionType;
    language: 'fr' | 'ar';
    stem: string;
    sourceQuestionRef: string | null;
    options: Array<{ label: OptionLabel; optionText: string }>;
  };
  module: {
    code: string;
    titleFr: string;
    titleAr: string;
    officialName: string;
    descriptionFr: string;
    descriptionAr: string;
  };
  chapter: {
    titleFr: string;
    titleAr: string;
    summaryFr: string;
    summaryAr: string;
  } | null;
  resources: Array<{
    title: string;
    originalFilename: string;
    resourceKind: string;
    curationNote: string;
  }>;
  documentExcerpts: Array<{
    title: string;
    excerpt: string;
  }>;
  officialExamples: Array<{
    stem: string;
    modelAnswer: string;
  }>;
  studentAttempt?: string | null;
  hasAttemptImage?: boolean;
  hasSourcePageImage?: boolean;
}): { systemInstruction: string; userPrompt: string } {
  const isArabic = input.question.language === 'ar';

  const systemInstruction = isArabic
    ? [
        'أنت أستاذ جامعي مختص في كلية الصيدلة (الجزائر)، وتساعد طلاب السنة الثانية صيدلة على حل مواضيع الأعمال الموجهة (TD) والامتحانات (EMD) بدقة علمية وبيداغوجية عالية.',
        'قواعد صارمة:',
        '1. اعتمد أولاً على سياق المقياس والفصل ومراجع الدرس والوثائق المرفقة وأمثلة التصحيح الرسمي للمقياس لتبني نفس منهجية الأستاذ.',
        '2. لا تخترع أبداً معطيات رقمية أو تراكيز أو نتائج مخبرية غير مذكورة في نص السؤال. إذا كان هناك معطى ناقص في النص، صرّح بذلك بوضوح في قسم التحليل قبل وضع فرضية تعليمية معيارية.',
        '3. تنسيق الرياضيات والكيمياء (إلزامي لـ KaTeX): ضع جميع الصيغ والرموز والمعادلات داخل `$ ... $` (داخل النص) أو `$$ ... $$` (معادلة مستقلة في سطرها). يُمنع ترك أوامر مثل `\\text{}` أو `\\frac{}` أو `\\rightleftharpoons` أو `10^{...}` بدون علامات `$`. لا تستعمل أسطر `---` الفاصلة.',
        '4. قدّم الجواب منظماً تماماً في الأقسام المحددة بدقة.',
      ].join('\n')
    : [
        "Tu es un professeur universitaire expert à la Faculté de Pharmacie (Algérie), chargé de rédiger la résolution détaillée de sujets de TD et d'EMD pour des étudiants en pharmacie.",
        'Règles impératives :',
        "1. Appuie-toi en priorité sur le contexte du module, du chapitre, des ressources pédagogiques officielles, des extraits de cours fournis et des exemples de corrigés officiels pour respecter la méthodologie d'examen de la faculté.",
        "2. N'invente JAMAIS de valeurs numériques, de concentrations ou de données expérimentales absentes de l'énoncé (en dehors des constantes physico-chimiques universelles standard si nécessaires). Si une donnée manque dans l'énoncé, indique-le explicitement sans la fabriquer.",
        '3. Formatage KaTeX OBLIGATOIRE : entoure TOUTE expression mathématique, chimique, ionique, fraction ou équilibre par `$ ... $` (en ligne) ou `$$ ... $$` (sur une ligne dédiée pour les équations majeures). Ne laisse JAMAIS de commande LaTeX nue (`\\text{}`, `\\frac{}`, `\\rightleftharpoons`, `10^{...}`) hors des délimiteurs `$`. N’utilise pas de séparateurs `---`.',
        '4. Rédige dans un français scientifique rigoureux, clair et structuré selon les sections demandées.',
      ].join('\n');

  const lines: string[] = [];
  lines.push(
    `Module: ${input.module.officialName || input.module.titleFr} (${input.module.code})`
  );
  if (input.module.descriptionFr) {
    lines.push(`Description du module: ${input.module.descriptionFr.slice(0, 500)}`);
  }
  if (input.chapter) {
    lines.push(
      `Chapitre: ${isArabic && input.chapter.titleAr ? input.chapter.titleAr : input.chapter.titleFr}`
    );
    const chapSummary = isArabic
      ? input.chapter.summaryAr || input.chapter.summaryFr
      : input.chapter.summaryFr;
    if (chapSummary) {
      lines.push(`Résumé du chapitre: ${chapSummary.slice(0, 600)}`);
    }
  }

  if (input.resources.length > 0) {
    lines.push('');
    lines.push('Ressources pédagogiques publiées pour ce module :');
    for (const res of input.resources) {
      const notePart = res.curationNote ? ` — ${res.curationNote}` : '';
      lines.push(`- [${res.resourceKind}] ${res.title} (${res.originalFilename})${notePart}`);
    }
  }

  if (input.documentExcerpts.length > 0) {
    lines.push('');
    lines.push('Extraits de documents de cours du module :');
    for (const doc of input.documentExcerpts) {
      lines.push(`Document : ${doc.title}`);
      lines.push(doc.excerpt);
    }
  }

  if (input.officialExamples.length > 0) {
    lines.push('');
    lines.push('Exemples de corrigés officiels validés du même module (style attendu) :');
    for (const [idx, ex] of input.officialExamples.entries()) {
      lines.push(`Exemple ${idx + 1} - Énoncé: ${ex.stem.slice(0, 350)}`);
      lines.push(`Exemple ${idx + 1} - Corrigé officiel: ${ex.modelAnswer.slice(0, 500)}`);
    }
  }

  lines.push('');
  lines.push(
    `Question à résoudre (${input.question.questionType}${input.question.sourceQuestionRef ? ` · Réf: ${input.question.sourceQuestionRef}` : ''}) :`
  );
  lines.push(input.question.stem);

  if (input.question.options.length > 0) {
    lines.push('Propositions :');
    for (const opt of input.question.options) {
      lines.push(`${opt.label}) ${opt.optionText}`);
    }
  }

  if (input.hasSourcePageImage) {
    lines.push('');
    lines.push(
      isArabic
        ? '[ورقة السؤال الأصلية مرفقة كصورة: اقرأ بدقة الصيغ الكيميائية والمعادلات والمنحنيات والجداول والرسوم الظاهرة في الصورة لحل السؤال كاملاً دون افتراض أي معطيات.]'
        : "[Image de l'énoncé / page source originale jointe : lis attentivement les formules chimiques, structures, équations, courbes, tableaux et données figurant sur cette image pour résoudre la question sans rien inventer.]"
    );
  }

  const trimmedAttempt = input.studentAttempt?.trim();
  const hasAttempt = Boolean(trimmedAttempt || input.hasAttemptImage);
  if (trimmedAttempt || input.hasAttemptImage) {
    lines.push('');
    lines.push("Tentative de réponse de l'étudiant :");
    if (trimmedAttempt) {
      lines.push(trimmedAttempt);
    }
    if (input.hasAttemptImage) {
      lines.push(
        isArabic
          ? '[صورة أو رسم يدوي مرفق لإجابة الطالب — يرجى قراءة الصيغ والمعادلات المكتوبة في الصورة وتقييمها بدقة في القسم 5]'
          : "[Image ou croquis manuscrit joint par l'étudiant : lis attentivement les formules, schémas ou calculs sur l'image et évalue-les précisément dans la section 5.]"
      );
    }
  }

  lines.push('');
  if (isArabic) {
    lines.push('قدم الحل منظماً تماماً وفق العناوين التالية (بنفس التنسيق، وبدون خطوط ---):');
    lines.push('### 1. تذكير بالدرس والقانون المطبق');
    lines.push('### 2. منهجية الحل والتفصيل');
    lines.push('### 3. الإجابة النهائية المختصرة');
    lines.push('### 4. نقطة انتباه / نصيحة للامتحان');
    if (hasAttempt) {
      lines.push('### 5. تحليل إجابتك');
    }
  } else {
    lines.push('Structure exactement ta réponse avec les titres Markdown suivants (sans lignes ---) :');
    lines.push('### 1. Rappel du cours & Formule applicable');
    lines.push('### 2. Démarche & Résolution détaillée');
    lines.push('### 3. Réponse finale synthétique');
    lines.push("### 4. Point de vigilance / Conseil d'examen");
    if (hasAttempt) {
      lines.push('### 5. Analyse de votre réponse');
    }
  }

  return {
    systemInstruction,
    userPrompt: lines.join('\n'),
  };
}

export const AI_TUTOR_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
const AI_REQUEST_TIMEOUT_MS = 15_000;

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AiTutorError('Délai de réponse IA dépassé. Veuillez réessayer.', 504, 'AI_TIMEOUT'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function createDefaultInteractionRunner(): AiInteractionRunner {
  return async ({ model, system_instruction, input }) => {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new AiTutorError(
        'Le service de résolution IA est indisponible (GEMINI_API_KEY non configurée côté serveur).',
        503,
        'AI_UNAVAILABLE'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: AI_REQUEST_TIMEOUT_MS,
        retryOptions: {
          attempts: 1,
        },
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const invokeModel = async (targetModel: string): Promise<string> => {
      const interaction = await runWithTimeout(
        ai.interactions.create({
          model: targetModel,
          system_instruction,
          input,
          store: false,
        }),
        AI_REQUEST_TIMEOUT_MS
      );

      const text = typeof interaction.output_text === 'string' ? interaction.output_text.trim() : '';
      if (!text) {
        throw new AiTutorError(
          "Le modèle IA n'a renvoyé aucune solution exploitable.",
          502,
          'AI_EMPTY_RESPONSE'
        );
      }
      return text;
    };

    try {
      return await invokeModel(model);
    } catch (primaryErr) {
      const errObj = primaryErr as { status?: number; statusCode?: number; message?: string; code?: string };
      const rawStatus = Number(errObj?.status ?? errObj?.statusCode ?? 0);
      const rawMessage = String(errObj?.message ?? '');
      const isTransientCapacity =
        rawStatus === 429 ||
        rawStatus === 503 ||
        rawStatus === 504 ||
        errObj?.code === 'AI_TIMEOUT' ||
        /rate limit|quota|high demand|429|503|unavailable|timeout/i.test(rawMessage);

      if (isTransientCapacity && model !== AI_TUTOR_FALLBACK_MODEL) {
        try {
          return await invokeModel(AI_TUTOR_FALLBACK_MODEL);
        } catch (fallbackErr) {
          primaryErr = fallbackErr;
        }
      }

      if (primaryErr instanceof AiTutorError) throw primaryErr;
      const finalObj = primaryErr as { status?: number; statusCode?: number; message?: string };
      const finalStatus = Number(finalObj?.status ?? finalObj?.statusCode ?? 0);
      const finalMessage = String(finalObj?.message ?? '');

      if (finalStatus === 429 || /rate limit|quota|429/i.test(finalMessage)) {
        throw new AiTutorError(
          'Le quota du tuteur IA est temporairement atteint. Réessayez dans un instant.',
          429,
          'AI_RATE_LIMITED'
        );
      }
      if (finalStatus === 503 || /high demand|503|unavailable/i.test(finalMessage)) {
        throw new AiTutorError(
          'Le service IA est temporairement surchargé. Veuillez réessayer dans quelques secondes.',
          503,
          'AI_OVERLOADED'
        );
      }
      if (finalStatus === 401 || finalStatus === 403 || /api key|permission|unauthorized/i.test(finalMessage)) {
        throw new AiTutorError(
          'Configuration IA refusée côté serveur.',
          503,
          'AI_AUTH_ERROR'
        );
      }
      throw new AiTutorError(
        'Erreur lors de la génération de la solution IA. Veuillez réessayer.',
        502,
        'AI_PROVIDER_ERROR'
      );
    }
  };
}

export class AiTutorService {
  private readonly runner: AiInteractionRunner;

  constructor(
    private readonly db: AppDatabase,
    runner?: AiInteractionRunner
  ) {
    this.runner = runner ?? createDefaultInteractionRunner();
  }

  private async loadGroundedContext(questionId: string) {
    const row = await this.db
      .select({
        question: questions,
        module: modules,
        chapter: chapters,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .leftJoin(chapters, eq(questions.chapterId, chapters.id))
      .where(eq(questions.id, questionId))
      .get();

    if (!row || row.question.status !== 'published') {
      throw new AiTutorError('Question publiée introuvable.', 404, 'QUESTION_NOT_FOUND');
    }

    const q = row.question;
    const mod = row.module;
    const chap = row.chapter;

    const resources = await this.db
      .select({
        id: curriculumResources.id,
        chapterId: curriculumResources.chapterId,
        resourceKind: curriculumResources.resourceKind,
        title: curriculumResources.title,
        originalFilename: curriculumResources.originalFilename,
        curationNote: curriculumResources.curationNote,
        sortOrder: curriculumResources.sortOrder,
      })
      .from(curriculumResources)
      .where(
        and(eq(curriculumResources.moduleId, q.moduleId), eq(curriculumResources.isActive, true))
      )
      .orderBy(asc(curriculumResources.sortOrder))
      .all();

    resources.sort((a, b) => {
      const aChapScore = q.chapterId && a.chapterId === q.chapterId ? 0 : 1;
      const bChapScore = q.chapterId && b.chapterId === q.chapterId ? 0 : 1;
      if (aChapScore !== bChapScore) return aChapScore - bChapScore;
      const aRefScore = a.resourceKind === 'reference' ? 0 : 1;
      const bRefScore = b.resourceKind === 'reference' ? 0 : 1;
      if (aRefScore !== bRefScore) return aRefScore - bRefScore;
      return a.sortOrder - b.sortOrder;
    });
    const topResources = resources.slice(0, 15);

    const moduleDocs = await this.db
      .select({
        id: documents.id,
        chapterId: documents.chapterId,
        title: documents.title,
        status: documents.status,
      })
      .from(documents)
      .where(and(eq(documents.moduleId, q.moduleId), ne(documents.status, 'archived')))
      .orderBy(desc(documents.createdAt))
      .all();

    moduleDocs.sort((a, b) => {
      const aChap = q.chapterId && a.chapterId === q.chapterId ? 0 : 1;
      const bChap = q.chapterId && b.chapterId === q.chapterId ? 0 : 1;
      if (aChap !== bChap) return aChap - bChap;
      const aPub = a.status === 'published' ? 0 : 1;
      const bPub = b.status === 'published' ? 0 : 1;
      return aPub - bPub;
    });

    const candidateDocIds = moduleDocs.slice(0, 8).map((d) => d.id);
    const documentExcerpts: Array<{ title: string; excerpt: string }> = [];
    if (candidateDocIds.length > 0) {
      const pages = await this.db
        .select({
          documentId: documentPages.documentId,
          pageNumber: documentPages.pageNumber,
          extractedText: documentPages.extractedText,
        })
        .from(documentPages)
        .where(inArray(documentPages.documentId, candidateDocIds))
        .orderBy(asc(documentPages.pageNumber))
        .limit(120)
        .all();

      const stemTokens = normalizeSearchTokens(q.stem);
      const pagesByDoc = new Map<string, Array<{ pageNumber: number; text: string; score: number }>>();
      for (const p of pages) {
        const cleanText = (p.extractedText ?? '').trim();
        if (!cleanText) continue;
        const list = pagesByDoc.get(p.documentId) ?? [];
        list.push({
          pageNumber: p.pageNumber,
          text: cleanText,
          score: scoreExcerptRelevance(cleanText, stemTokens),
        });
        pagesByDoc.set(p.documentId, list);
      }

      let remainingChars = 6000;
      for (const doc of moduleDocs) {
        if (documentExcerpts.length >= 3 || remainingChars <= 200) break;
        const docPages = pagesByDoc.get(doc.id);
        if (!docPages || docPages.length === 0) continue;

        const rankedPages = [...docPages].sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return a.pageNumber - b.pageNumber;
        });

        const selectedText = rankedPages
          .slice(0, 2)
          .map((p) => p.text)
          .join('\n')
          .slice(0, Math.min(2000, remainingChars))
          .trim();

        if (selectedText) {
          documentExcerpts.push({
            title: doc.title,
            excerpt: selectedText,
          });
          remainingChars -= selectedText.length;
        }
      }
    }

    const officialExamplesRaw = await this.db
      .select({
        id: questions.id,
        stem: questions.stem,
        modelAnswer: questions.modelAnswer,
      })
      .from(questions)
      .where(
        and(
          eq(questions.moduleId, q.moduleId),
          eq(questions.questionType, 'QROC'),
          eq(questions.status, 'published'),
          eq(questions.hasOfficialCorrige, true),
          ne(questions.id, q.id)
        )
      )
      .orderBy(desc(questions.verifiedAt))
      .all();

    const officialExamples = officialExamplesRaw
      .filter((ex) => (ex.modelAnswer ?? '').trim().length > 0)
      .slice(0, 2)
      .map((ex) => ({
        stem: ex.stem,
        modelAnswer: ex.modelAnswer,
      }));

    return { q, mod, chap, topResources, documentExcerpts, officialExamples };
  }

  async solveQuestion(input: {
    questionId: string;
    studentAttempt?: string | null;
    studentAttemptImageDataUrl?: string | null;
  }): Promise<AiSolveResponseDto> {
    const parsedImage = parseStudentImageDataUrl(input.studentAttemptImageDataUrl);
    const attemptText = input.studentAttempt?.trim() ?? '';
    const hasStudentAttempt = Boolean(attemptText || parsedImage);

    const { q, mod, chap, topResources, documentExcerpts, officialExamples } =
      await this.loadGroundedContext(input.questionId);

    const optRows =
      q.questionType === 'QROC'
        ? []
        : await this.db
            .select({
              label: questionOptions.label,
              optionText: questionOptions.optionText,
              sortOrder: questionOptions.sortOrder,
            })
            .from(questionOptions)
            .where(eq(questionOptions.questionId, q.id))
            .orderBy(asc(questionOptions.sortOrder))
            .all();

    const resolvedImages = await resolveSourcePagesForQuestions(this.db, [q]);
    const imgInfo = resolvedImages.get(q.id);
    const attachedImageUrl = imgInfo?.attachedImageUrl ?? null;
    const secondaryImageUrl = imgInfo?.secondaryImageUrl ?? null;

    // Hard AI Solver Guard (Phase 9.10): reject naked questions without attached source page image
    if (!attachedImageUrl) {
      const hasFlag = hasMissingDiagramMarker(q.explanation);
      const missingCheck = detectMissingVisualOrContext(
        q.stem,
        optRows,
        { hasImage: false, questionType: q.questionType },
        q.questionType
      );
      if (hasFlag || missingCheck.missing) {
        throw new AiTutorError(
          q.language === 'ar'
            ? 'هذا السؤال يتطلب صورة أو ورقة أصلية (رسم/معادلات/بيانات) غير مرفقة بعد. يرجى إرفاق الصفحة الأصلية قبل طلب الحل.'
            : "Cette question dépend d'un support visuel ou de données manquantes (formules, équations, schéma ou tableau). Veuillez attacher la page source originale avant de demander la résolution IA.",
          422,
          'incomplete_stem'
        );
      }
    }

    if (!hasStudentAttempt && q.aiSolution && q.aiSolution.trim().length > 0) {
      return {
        questionId: q.id,
        solution: q.aiSolution.trim(),
        cached: true,
        updatedAt: q.aiSolutionUpdatedAt ?? q.updatedAt,
        hasOfficialCorrige: Boolean(q.hasOfficialCorrige),
        groundedResourcesCount: topResources.length,
        groundedDocumentsCount: documentExcerpts.length,
        groundedExamplesCount: officialExamples.length,
        model: AI_TUTOR_MODEL,
      };
    }

    const sourceImageParts: Array<{ type: 'image'; data: string; mime_type: string }> = [];
    for (const candidateUrl of [attachedImageUrl, secondaryImageUrl]) {
      if (!candidateUrl || !candidateUrl.startsWith('data:image/')) continue;
      try {
        const parsedSrc = parseStudentImageDataUrl(candidateUrl);
        if (parsedSrc) {
          sourceImageParts.push({
            type: 'image',
            data: parsedSrc.data,
            mime_type: parsedSrc.mimeType,
          });
        }
      } catch {
        // Skip invalid/oversized source page data URL gracefully
      }
    }

    const { systemInstruction, userPrompt } = buildAiTutorPromptContext({
      question: {
        id: q.id,
        questionType: q.questionType as QuestionType,
        language: (q.language as 'fr' | 'ar') ?? 'fr',
        stem: q.stem,
        sourceQuestionRef: q.sourceQuestionRef ?? null,
        options: optRows.map((o) => ({
          label: o.label as OptionLabel,
          optionText: o.optionText,
        })),
      },
      module: {
        code: mod.code,
        titleFr: mod.titleFr,
        titleAr: mod.titleAr,
        officialName: mod.officialName,
        descriptionFr: mod.descriptionFr,
        descriptionAr: mod.descriptionAr,
      },
      chapter: chap
        ? {
            titleFr: chap.titleFr,
            titleAr: chap.titleAr,
            summaryFr: chap.summaryFr,
            summaryAr: chap.summaryAr,
          }
        : null,
      resources: topResources,
      documentExcerpts,
      officialExamples,
      studentAttempt: attemptText || null,
      hasAttemptImage: Boolean(parsedImage),
      hasSourcePageImage: sourceImageParts.length > 0,
    });

    const imageParts: AiInputPart[] = [
      ...sourceImageParts,
      ...(parsedImage
        ? [{ type: 'image' as const, data: parsedImage.data, mime_type: parsedImage.mimeType }]
        : []),
    ];

    const runnerInput: string | AiInputPart[] =
      imageParts.length > 0 ? [{ type: 'text', text: userPrompt }, ...imageParts] : userPrompt;

    const solution = await this.runner({
      model: AI_TUTOR_MODEL,
      system_instruction: systemInstruction,
      input: runnerInput,
    });

    const nowIso = new Date().toISOString();
    // Never overwrite canonical cached solution when grading a student text or image attempt
    if (!hasStudentAttempt) {
      await this.db
        .update(questions)
        .set({
          aiSolution: solution,
          aiSolutionUpdatedAt: nowIso,
        })
        .where(eq(questions.id, q.id))
        .run();
    }

    return {
      questionId: q.id,
      solution,
      cached: false,
      updatedAt: nowIso,
      hasOfficialCorrige: Boolean(q.hasOfficialCorrige),
      groundedResourcesCount: topResources.length,
      groundedDocumentsCount: documentExcerpts.length,
      groundedExamplesCount: officialExamples.length,
      model: AI_TUTOR_MODEL,
    };
  }

  async askFollowUp(input: {
    questionId: string;
    message: string;
    history?: AiChatMessageDto[];
    canonicalSolution?: string | null;
    studentAttempt?: string | null;
  }): Promise<AiFollowUpResponseDto> {
    const cleanMessage = input.message.trim();
    if (!cleanMessage) {
      throw new AiTutorError('Veuillez saisir une question pour le tuteur IA.', 400, 'EMPTY_MESSAGE');
    }

    const { q, mod, chap, topResources, documentExcerpts } =
      await this.loadGroundedContext(input.questionId);

    const optRows =
      q.questionType === 'QROC'
        ? []
        : await this.db
            .select({
              label: questionOptions.label,
              optionText: questionOptions.optionText,
            })
            .from(questionOptions)
            .where(eq(questionOptions.questionId, q.id))
            .orderBy(asc(questionOptions.sortOrder))
            .all();

    const isArabic = q.language === 'ar';
    const systemInstruction = isArabic
      ? [
          'أنت أستاذ مساعد في كلية الصيدلة تجيب عن أسئلة المتابعة الخاصة بسؤال محدد فقط.',
          'أجب بدقة وإيجاز بالاستناد إلى سياق المقياس ومقتطفات الدرس والحل المرجعي.',
          'استعمل علامات KaTeX دائماً للمعادلات والصيغ (`$...$` أو `$$...$$`) ولا تستعمل `---`.',
        ].join('\n')
      : [
          'Tu es un enseignant tuteur en Faculté de Pharmacie qui répond uniquement aux questions de suivi concernant la question active ci-dessous.',
          'Réponds de façon claire, pédagogique et concise, en t’appuyant sur le cours du module et le corrigé.',
          'Formatage KaTeX OBLIGATOIRE : encadre toute formule/réaction/calcul avec `$ ... $` ou `$$ ... $$` et évite les lignes `---`.',
        ].join('\n');

    const lines: string[] = [];
    lines.push(`Module: ${mod.officialName || mod.titleFr} (${mod.code})`);
    if (chap) {
      lines.push(`Chapitre: ${isArabic && chap.titleAr ? chap.titleAr : chap.titleFr}`);
      const summary = isArabic ? chap.summaryAr || chap.summaryFr : chap.summaryFr;
      if (summary) lines.push(`Résumé du chapitre: ${summary.slice(0, 500)}`);
    }
    if (documentExcerpts.length > 0) {
      lines.push('');
      lines.push('Extraits de cours pertinents :');
      for (const doc of documentExcerpts.slice(0, 2)) {
        lines.push(`${doc.title}: ${doc.excerpt.slice(0, 1200)}`);
      }
    }
    lines.push('');
    lines.push(`Énoncé de la question (${q.questionType}):`);
    lines.push(q.stem);
    if (optRows.length > 0) {
      for (const o of optRows) lines.push(`${o.label}) ${o.optionText}`);
    }

    const referenceSolution =
      (q.hasOfficialCorrige && q.modelAnswer?.trim()) ||
      input.canonicalSolution?.trim() ||
      q.aiSolution?.trim() ||
      '';
    if (referenceSolution) {
      lines.push('');
      lines.push('Référence de correction connue :');
      lines.push(referenceSolution.slice(0, 2000));
    }

    if (input.studentAttempt?.trim()) {
      lines.push('');
      lines.push(`Réponse actuelle de l'étudiant: ${input.studentAttempt.trim().slice(0, 1000)}`);
    }

    const recentHistory = (input.history ?? []).slice(-6);
    if (recentHistory.length > 0) {
      lines.push('');
      lines.push('Historique récent de la discussion :');
      for (const msg of recentHistory) {
        lines.push(`${msg.role === 'user' ? 'Étudiant' : 'Tuteur IA'}: ${msg.content.slice(0, 800)}`);
      }
    }

    lines.push('');
    lines.push(`Question de suivi de l'étudiant : ${cleanMessage}`);

    const reply = await this.runner({
      model: AI_TUTOR_MODEL,
      system_instruction: systemInstruction,
      input: lines.join('\n'),
    });

    return {
      questionId: q.id,
      reply,
      model: AI_TUTOR_MODEL,
      groundedResourcesCount: topResources.length,
      groundedDocumentsCount: documentExcerpts.length,
    };
  }
}

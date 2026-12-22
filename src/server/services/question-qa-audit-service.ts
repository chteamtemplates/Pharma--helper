import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  auditLog,
  questionOptions,
  questionSourcePages,
  questions,
} from '../db/schema';
import {
  CROP_PRESET_BOTTOM_HALF,
  CROP_PRESET_TOP_HALF,
  extractJsonObjectFromText,
  normalizeAndClampCropRect,
  parseQaAuditJson,
  sanitizeAiAuditResponse,
  serializeSourcePageCrop,
  type QaAuditRecord,
  type SourcePageCropRect,
} from '../../lib/questionCropAndAuditHelpers';
import { stripMissingDiagramMarker } from '../../lib/questionDiagramHelpers';
import { parseStudentImageDataUrl, type AiInputPart } from './ai-tutor-service';
import { isQuestionMissingDiagram } from './question-service';

const QA_AUDIT_MODEL = 'gemini-helium';
const QA_AUDIT_TIMEOUT_MS = 45_000;
const MAX_BATCH_SIZE = 10;
const QCM_MAX_BATCH_SIZE = 15;

export class QuestionQaAuditError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'QA_AUDIT_ERROR'
  ) {
    super(message);
  }
}

export type QaAuditRunner = (params: {
  model: string;
  system_instruction: string;
  input: string | AiInputPart[];
}) => Promise<string>;

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new QuestionQaAuditError('Délai de réponse IA dépassé.', 504, 'AI_TIMEOUT')
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function createDefaultQaRunner(): QaAuditRunner {
  return async ({ model, system_instruction, input }) => {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new QuestionQaAuditError(
        'Le service IA est indisponible (GEMINI_API_KEY non configurée côté serveur).',
        503,
        'AI_UNAVAILABLE'
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: QA_AUDIT_TIMEOUT_MS,
        retryOptions: { attempts: 1 },
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const interaction = await runWithTimeout(
      ai.interactions.create({
        model,
        system_instruction,
        input,
        store: false,
      }),
      QA_AUDIT_TIMEOUT_MS
    );

    const text =
      typeof interaction.output_text === 'string' ? interaction.output_text.trim() : '';
    if (!text) {
      throw new QuestionQaAuditError(
        "Le modèle IA n'a renvoyé aucune analyse exploitable.",
        502,
        'AI_EMPTY_RESPONSE'
      );
    }
    return text;
  };
}

function safeParseKeywords(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function tryImagePartFromDataUrl(dataUrl: string | null | undefined): AiInputPart | null {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
  try {
    const parsed = parseStudentImageDataUrl(dataUrl);
    if (!parsed) return null;
    return {
      type: 'image',
      mime_type: parsed.mimeType,
      data: parsed.data,
    };
  } catch {
    return null;
  }
}

export const aiAuditBatchSchema = z.object({
  questionIds: z.array(z.string().trim().min(1)).max(MAX_BATCH_SIZE).optional(),
  batchSize: z.coerce.number().int().min(1).max(MAX_BATCH_SIZE).optional().default(10),
  onlyUnaudited: z.boolean().optional().default(true),
  statusFilter: z
    .enum(['in_review', 'published', 'all'])
    .optional()
    .default('in_review'),
});

export const qcmAiAuditBatchSchema = z.object({
  questionIds: z.array(z.string().trim().min(1)).max(QCM_MAX_BATCH_SIZE).optional(),
  batchSize: z.coerce.number().int().min(1).max(QCM_MAX_BATCH_SIZE).optional().default(15),
  onlyUnaudited: z.boolean().optional().default(true),
  statusFilter: z
    .enum(['in_review', 'published', 'all'])
    .optional()
    .default('in_review'),
});

const QCM_QA_AUDIT_SYSTEM_INSTRUCTION = `Tu es un auditeur qualité pharmaceutique expert en QCM/QCS (programme Algérie 2e année pharmacie).
On te fournit un QCM ou QCS extrait d'un PDF universitaire (énoncé, propositions A-E avec indicateurs isCorrect actuels, et éventuellement l'image de la page PDF d'origine).
Analyse rigoureusement (y compris les réponses surlignées/en gras/en rouge/cochées visibles sur l'image PDF !) et réponds STRICTEMENT en JSON valide (aucun texte hors JSON) :
{
  "status": "aligned" | "misaligned" | "missing_key" | "merged_or_truncated" | "formatting_issues",
  "reason": "Explication concise en français (1 à 2 phrases)",
  "suggestedStem": "string ou null (énoncé nettoyé si faute OCR ou titre pollué)",
  "suggestedAnswer": "string ou null (ex: 'B' ou 'A, C' si la bonne réponse est certaine à partir du corrigé visible)",
  "suggestedOptions": null ou [
    { "label": "A", "optionText": "...", "isCorrect": false },
    { "label": "B", "optionText": "...", "isCorrect": true }
  ]
}

Règles strictes :
- "aligned" : énoncé, propositions et clé de correction actuels sont cohérents et scientifiquement corrects.
- "misaligned" : la clé actuelle (isCorrect) contredit le corrigé visible sur le PDF OU est scientifiquement fausse / décalée d'une autre question.
- "missing_key" : aucune bonne réponse n'est marquée actuellement (clé absente ou uniquement visuelle/couleur non extraite). Propose "suggestedAnswer" et "suggestedOptions" uniquement si la réponse est lisible ou scientifiquement établie.
- "merged_or_truncated" : deux questions fusionnées ou proposition manquante / tronquée.
- "formatting_issues" : formules chimiques coupées, fautes OCR mineures, parasites type "R :" ou "Réponse :" dans une proposition.
Ne publie jamais automatiquement et ne modifie pas arbitrairement les termes scientifiques du sujet.`;

const QA_AUDIT_SYSTEM_INSTRUCTION = `Tu es un auditeur qualité pharmaceutique expert en chimie analytique, biochimie, pharmacologie et sciences pharmaceutiques (programme Algérie 2e année).
On te fournit un QROC extrait d'un PDF universitaire (énoncé, corrigé officiel éventuel, mots-clés, et éventuellement l'image de la page PDF d'origine).
Analyse rigoureusement et réponds STRICTEMENT en JSON valide (aucun texte hors JSON) avec le schéma :
{
  "status": "aligned" | "misaligned" | "merged_or_truncated" | "formatting_issues",
  "reason": "Explication concise en français (1 à 2 phrases)",
  "suggestedStem": "string ou null (énoncé nettoyé avec titre d'exercice clair ex: 'Exercice N° 06 (La mesna) : ...')",
  "suggestedModelAnswer": "string ou null (corrigé nettoyé : opérateurs × restaurés, formules chimiques KaTeX ex: $\\\\text{H}_2\\\\text{O}_2$, calculs propres)",
  "suggestedKeywords": ["mot-clé utile"] ou null (supprime tout bruit numérique type '102+10'),
  "splitProposal": null ou [
    { "stem": "...", "modelAnswer": "...", "keywords": ["..."], "cropRect": { "x": 0, "y": 0, "w": 1, "h": 0.52 } },
    { "stem": "...", "modelAnswer": "...", "keywords": ["..."], "cropRect": { "x": 0, "y": 0.48, "w": 1, "h": 0.52 } }
  ]
}

Règles de classification strictes :
- "aligned" : l'énoncé et le corrigé correspondent au même exercice et sont scientifiquement cohérents avec la page PDF.
- "misaligned" : corrigé décalé (mauvais exercice) OU contradiction factuelle directe par rapport à la page PDF (ex: virage bleu violacé vs coloration rose en manganimétrie).
- "merged_or_truncated" : deux exercices fusionnés dans une seule carte (ex: Exercice 06 + Exercice 07) OU solution tronquée en plein calcul. Dans ce cas, propose "splitProposal" si deux exercices distincts sont présents.
- "formatting_issues" : opérateurs × manquants (ex: 164,20,1015), formules coupées (H 2 O 2), fautes OCR ou mots-clés parasites (102+10), mais science globalement juste.
Ne modifie jamais arbitrairement les valeurs numériques de la feuille originale.`;

const DETECT_CROP_SYSTEM_INSTRUCTION = `Tu es un outil de détection de zone sur une page de TD/examen universitaire.
Localise le bloc correspondant à l'énoncé demandé sur la page PDF fournie.
Réponds STRICTEMENT en JSON valide (aucun texte hors JSON) :
{
  "x": 0.0,
  "y": 0.0,
  "w": 1.0,
  "h": 0.5
}
où x, y, w, h sont normalisés entre 0 et 1 (x = bord gauche, y = bord haut, w = largeur, h = hauteur). Ajoute une petite marge confortable autour du bloc (titre + schémas/formules inclus).`;

export class QuestionQaAuditService {
  private readonly db: AppDatabase;
  private readonly runner: QaAuditRunner;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    runner?: QaAuditRunner
  ) {
    this.db = resolveDb(dbOrConn);
    this.runner = runner ?? createDefaultQaRunner();
  }

  /**
   * Detects normalized exercise crop bounding box using Gemini Vision.
   * Gracefully falls back with `{ unavailable: true, reason }` when GEMINI_API_KEY
   * is not configured or the vision call fails, so manual presets keep working.
   */
  async detectExerciseCropBox(
    actorUserId: string,
    questionId: string
  ): Promise<{
    questionId: string;
    detected: boolean;
    unavailable?: boolean;
    cropRect: SourcePageCropRect | null;
    reason?: string;
  }> {
    const row = await this.db
      .select({
        id: questions.id,
        stem: questions.stem,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
      })
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();

    if (!row) {
      throw new QuestionQaAuditError('Question introuvable.', 404, 'QUESTION_NOT_FOUND');
    }

    let imageDataUrl: string | null =
      row.imageUrl && row.imageUrl.trim().length > 0 ? row.imageUrl.trim() : null;
    if (!imageDataUrl && row.sourcePageImageId) {
      const page = await this.db
        .select({ imageDataUrl: questionSourcePages.imageDataUrl })
        .from(questionSourcePages)
        .where(eq(questionSourcePages.id, row.sourcePageImageId))
        .get();
      imageDataUrl = page?.imageDataUrl ?? null;
    }

    const imagePart = tryImagePartFromDataUrl(imageDataUrl);
    if (!imagePart) {
      return {
        questionId,
        detected: false,
        cropRect: null,
        reason: 'Aucune image de support exploitable attachée à cette question.',
      };
    }

    try {
      const rawText = await this.runner({
        model: QA_AUDIT_MODEL,
        system_instruction: DETECT_CROP_SYSTEM_INSTRUCTION,
        input: [
          imagePart,
          {
            type: 'text',
            text: `Énoncé à localiser sur cette page :\n${row.stem}`,
          },
        ],
      });

      const parsedObj = extractJsonObjectFromText(rawText);
      const rect = normalizeAndClampCropRect(parsedObj);
      if (!rect) {
        return {
          questionId,
          detected: false,
          cropRect: null,
          reason: 'Coordonnées retournées invalides — utilisez les préréglages manuels.',
        };
      }

      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question.crop_box_detected_ai',
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({ cropRect: rect }),
        })
        .run();

      return {
        questionId,
        detected: true,
        cropRect: rect,
      };
    } catch (err) {
      const unavailable =
        err instanceof QuestionQaAuditError && err.code === 'AI_UNAVAILABLE';
      return {
        questionId,
        detected: false,
        unavailable,
        cropRect: null,
        reason: unavailable
          ? 'Clé IA indisponible — utilisez Moitié haute / Moitié basse ou Recadrer.'
          : 'Détection automatique impossible — utilisez les préréglages manuels.',
      };
    }
  }

  /**
   * Non-destructively audits up to 10 QROCs using server Gemini Vision + text,
   * storing strictly validated results in `questions.qa_audit_json`.
   * NEVER overwrites `model_answer` or publishes automatically.
   */
  async auditQrocBatch(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    auditedCount: number;
    skippedCount: number;
    failedCount: number;
    results: Array<{
      questionId: string;
      qaAudit: QaAuditRecord | null;
      error?: string;
    }>;
  }> {
    const parsed = aiAuditBatchSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new QuestionQaAuditError(
        parsed.error.issues[0]?.message ?? 'Paramètres d’audit invalides.',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { questionIds, batchSize, onlyUnaudited, statusFilter } = parsed.data;
    const limit = Math.min(batchSize, MAX_BATCH_SIZE);

    let targets;
    if (questionIds && questionIds.length > 0) {
      targets = await this.db
        .select()
        .from(questions)
        .where(
          and(
            eq(questions.questionType, 'QROC'),
            inArray(questions.id, questionIds.slice(0, MAX_BATCH_SIZE))
          )
        )
        .all();
    } else {
      const conds = [eq(questions.questionType, 'QROC')];
      if (statusFilter !== 'all') {
        conds.push(eq(questions.status, statusFilter));
      }
      if (onlyUnaudited) {
        conds.push(isNull(questions.qaAuditJson));
      }
      targets = await this.db
        .select()
        .from(questions)
        .where(and(...conds))
        .orderBy(desc(questions.updatedAt))
        .limit(limit)
        .all();
    }

    // Batch-load attached source pages (zero N+1)
    const pageIds = Array.from(
      new Set(
        targets
          .map((t) => t.sourcePageImageId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const pageMap = new Map<string, string>();
    if (pageIds.length > 0) {
      const pages = await this.db
        .select({
          id: questionSourcePages.id,
          imageDataUrl: questionSourcePages.imageDataUrl,
        })
        .from(questionSourcePages)
        .where(inArray(questionSourcePages.id, pageIds))
        .all();
      for (const p of pages) {
        pageMap.set(p.id, p.imageDataUrl);
      }
    }

    const results: Array<{
      questionId: string;
      qaAudit: QaAuditRecord | null;
      error?: string;
    }> = [];
    let auditedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const nowIso = new Date().toISOString();

    for (const q of targets) {
      const keywords = safeParseKeywords(q.keywordsJson);
      const imageDataUrl =
        (q.imageUrl && q.imageUrl.trim().length > 0 ? q.imageUrl.trim() : null) ??
        (q.sourcePageImageId ? pageMap.get(q.sourcePageImageId) ?? null : null);
      const imagePart = tryImagePartFromDataUrl(imageDataUrl);

      const promptText = [
        `Référence : ${q.sourceQuestionRef ?? 'N/A'}`,
        `Statut corrigé officiel : ${q.hasOfficialCorrige ? 'Oui' : 'Non'}`,
        `Énoncé actuel :\n${q.stem}`,
        `Corrigé type actuel :\n${q.modelAnswer?.trim() || '(vide)'}`,
        `Mots-clés actuels : ${keywords.length > 0 ? keywords.join(', ') : '(aucun)'}`,
        imagePart
          ? "Une image de la page PDF d'origine est jointe : compare directement l'énoncé et le corrigé avec cette feuille."
          : "Aucune image jointe pour cette question : analyse uniquement le texte et la cohérence scientifique/formatage.",
      ].join('\n\n');

      const input: string | AiInputPart[] = imagePart
        ? [imagePart, { type: 'text', text: promptText }]
        : promptText;

      try {
        const rawText = await this.runner({
          model: QA_AUDIT_MODEL,
          system_instruction: QA_AUDIT_SYSTEM_INSTRUCTION,
          input,
        });
        const validated = sanitizeAiAuditResponse(rawText, {
          auditedAt: nowIso,
          model: QA_AUDIT_MODEL,
        });
        if (!validated) {
          failedCount += 1;
          results.push({
            questionId: q.id,
            qaAudit: null,
            error: 'Réponse IA malformée ignorée sans modification.',
          });
          continue;
        }

        await this.db
          .update(questions)
          .set({
            qaAuditJson: JSON.stringify(validated),
            updatedAt: nowIso,
          })
          .where(eq(questions.id, q.id))
          .run();

        auditedCount += 1;
        results.push({ questionId: q.id, qaAudit: validated });
      } catch (err) {
        if (err instanceof QuestionQaAuditError && err.code === 'AI_UNAVAILABLE') {
          throw err;
        }
        failedCount += 1;
        results.push({
          questionId: q.id,
          qaAudit: null,
          error: err instanceof Error ? err.message : 'Erreur d’audit IA.',
        });
      }
    }

    skippedCount = Math.max(0, targets.length - auditedCount - failedCount);

    if (auditedCount > 0) {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question_bank.qroc_ai_audit_batch',
          targetType: 'question_bank',
          targetId: 'qroc',
          metadataJson: JSON.stringify({
            auditedCount,
            failedCount,
            skippedCount,
          }),
        })
        .run();
    }

    return { auditedCount, skippedCount, failedCount, results };
  }

  /**
   * Phase 9.12: Non-destructively audits up to 15 QCM/QCS items using server
   * Gemini Vision + text, storing strictly validated results in `questions.qa_audit_json`.
   * NEVER overwrites official option keys or publishes automatically.
   */
  async auditQcmBatch(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    auditedCount: number;
    skippedCount: number;
    failedCount: number;
    results: Array<{
      questionId: string;
      qaAudit: QaAuditRecord | null;
      error?: string;
    }>;
  }> {
    const parsed = qcmAiAuditBatchSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new QuestionQaAuditError(
        parsed.error.issues[0]?.message ?? 'Paramètres d’audit QCM invalides.',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { questionIds, batchSize, onlyUnaudited, statusFilter } = parsed.data;
    const limit = Math.min(batchSize, QCM_MAX_BATCH_SIZE);

    let targets;
    if (questionIds && questionIds.length > 0) {
      targets = await this.db
        .select()
        .from(questions)
        .where(
          and(
            inArray(questions.questionType, ['QCM', 'QCS']),
            inArray(questions.id, questionIds.slice(0, QCM_MAX_BATCH_SIZE))
          )
        )
        .all();
    } else {
      const conds = [inArray(questions.questionType, ['QCM', 'QCS'])];
      if (statusFilter !== 'all') {
        conds.push(eq(questions.status, statusFilter));
      }
      if (onlyUnaudited) {
        conds.push(isNull(questions.qaAuditJson));
      }
      targets = await this.db
        .select()
        .from(questions)
        .where(and(...conds))
        .orderBy(desc(questions.updatedAt))
        .limit(limit)
        .all();
    }

    const targetIds = targets.map((t) => t.id);
    const optsByQ = new Map<
      string,
      Array<{ label: string; optionText: string; isCorrect: boolean }>
    >();
    if (targetIds.length > 0) {
      const optRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          label: questionOptions.label,
          optionText: questionOptions.optionText,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, targetIds))
        .all();
      for (const o of optRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({
          label: o.label,
          optionText: o.optionText,
          isCorrect: Boolean(o.isCorrect),
        });
        optsByQ.set(o.questionId, list);
      }
    }

    const pageIds = Array.from(
      new Set(
        targets
          .map((t) => t.sourcePageImageId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const pageMap = new Map<string, string>();
    if (pageIds.length > 0) {
      const pages = await this.db
        .select({
          id: questionSourcePages.id,
          imageDataUrl: questionSourcePages.imageDataUrl,
        })
        .from(questionSourcePages)
        .where(inArray(questionSourcePages.id, pageIds))
        .all();
      for (const p of pages) {
        pageMap.set(p.id, p.imageDataUrl);
      }
    }

    const results: Array<{
      questionId: string;
      qaAudit: QaAuditRecord | null;
      error?: string;
    }> = [];
    let auditedCount = 0;
    let failedCount = 0;
    const nowIso = new Date().toISOString();

    for (const q of targets) {
      const opts = (optsByQ.get(q.id) ?? []).sort((a, b) => a.label.localeCompare(b.label));
      const formattedOptions =
        opts.length > 0
          ? opts
              .map(
                (o) => `${o.label}. ${o.optionText} [${o.isCorrect ? 'isCorrect=true' : 'isCorrect=false'}]`
              )
              .join('\n')
          : '(aucune proposition)';

      const imageDataUrl =
        (q.imageUrl && q.imageUrl.trim().length > 0 ? q.imageUrl.trim() : null) ??
        (q.sourcePageImageId ? pageMap.get(q.sourcePageImageId) ?? null : null);
      const imagePart = tryImagePartFromDataUrl(imageDataUrl);

      const promptText = [
        `Type : ${q.questionType}`,
        `Référence : ${q.sourceQuestionRef ?? 'N/A'}`,
        `Énoncé actuel :\n${q.stem}`,
        `Propositions actuelles :\n${formattedOptions}`,
        `Explication actuelle : ${q.explanation?.trim() || '(vide)'}`,
        imagePart
          ? "Une image de la page PDF d'origine est jointe : vérifie les réponses cochées, en gras, en rouge ou surlignées."
          : 'Aucune image jointe : analyse le texte, le formatage et la cohérence scientifique.',
      ].join('\n\n');

      const input: string | AiInputPart[] = imagePart
        ? [imagePart, { type: 'text', text: promptText }]
        : promptText;

      try {
        const rawText = await this.runner({
          model: QA_AUDIT_MODEL,
          system_instruction: QCM_QA_AUDIT_SYSTEM_INSTRUCTION,
          input,
        });
        const validated = sanitizeAiAuditResponse(rawText, {
          auditedAt: nowIso,
          model: QA_AUDIT_MODEL,
        });
        if (!validated) {
          failedCount += 1;
          results.push({
            questionId: q.id,
            qaAudit: null,
            error: 'Réponse IA malformée ignorée sans modification.',
          });
          continue;
        }

        await this.db
          .update(questions)
          .set({
            qaAuditJson: JSON.stringify(validated),
            updatedAt: nowIso,
          })
          .where(eq(questions.id, q.id))
          .run();

        auditedCount += 1;
        results.push({ questionId: q.id, qaAudit: validated });
      } catch (err) {
        if (err instanceof QuestionQaAuditError && err.code === 'AI_UNAVAILABLE') {
          throw err;
        }
        failedCount += 1;
        results.push({
          questionId: q.id,
          qaAudit: null,
          error: err instanceof Error ? err.message : 'Erreur d’audit IA.',
        });
      }
    }

    const skippedCount = Math.max(0, targets.length - auditedCount - failedCount);

    if (auditedCount > 0) {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question_bank.qcm_ai_audit_batch',
          targetType: 'question_bank',
          targetId: 'qcm_qcs',
          metadataJson: JSON.stringify({
            auditedCount,
            failedCount,
            skippedCount,
          }),
        })
        .run();
    }

    return { auditedCount, skippedCount, failedCount, results };
  }

  /**
   * 1-click "Appliquer le nettoyage": copies suggestedStem / suggestedModelAnswer /
   * suggestedKeywords from `qa_audit_json` into the card, strictly keeping `in_review`
   * (NEVER auto-publishes!).
   */
  async applyCleanedSuggestion(actorUserId: string, questionId: string) {
    const existing = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();

    if (!existing) {
      throw new QuestionQaAuditError('Question introuvable.', 404, 'QUESTION_NOT_FOUND');
    }

    const audit = parseQaAuditJson(existing.qaAuditJson);
    if (!audit) {
      throw new QuestionQaAuditError(
        "Aucun audit IA disponible pour cette question.",
        400,
        'NO_QA_AUDIT'
      );
    }

    const nextStem = audit.suggestedStem ?? existing.stem;
    const nextModelAnswer = audit.suggestedModelAnswer ?? existing.modelAnswer;
    const nextKeywordsJson = audit.suggestedKeywords
      ? JSON.stringify(audit.suggestedKeywords)
      : existing.keywordsJson;
    const hasImage = Boolean(
      (existing.imageUrl && existing.imageUrl.trim().length > 0) ||
        (existing.sourcePageImageId && existing.sourcePageImageId.trim().length > 0)
    );
    const nextExplanation = hasImage
      ? stripMissingDiagramMarker(existing.explanation)
      : existing.explanation;
    const nowIso = new Date().toISOString();

    const updatedAudit: QaAuditRecord = {
      ...audit,
      status: 'aligned',
      reason: `Nettoyage IA appliqué le ${nowIso.slice(0, 10)} (en attente de validation admin).`,
      auditedAt: nowIso,
    };

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(questions)
        .set({
          stem: nextStem,
          modelAnswer: nextModelAnswer,
          keywordsJson: nextKeywordsJson,
          explanation: nextExplanation,
          status: existing.status === 'published' ? 'in_review' : existing.status,
          verifiedBy: existing.status === 'published' ? null : existing.verifiedBy,
          verifiedAt: existing.status === 'published' ? null : existing.verifiedAt,
          qaAuditJson: JSON.stringify(updatedAudit),
          updatedAt: nowIso,
        })
        .where(eq(questions.id, questionId))
        .run();

      // Phase 9.12: For QCM/QCS, apply suggestedOptions cleanly while staying in_review
      if (
        existing.questionType !== 'QROC' &&
        audit.suggestedOptions &&
        audit.suggestedOptions.length >= 2
      ) {
        await tx
          .delete(questionOptions)
          .where(eq(questionOptions.questionId, questionId))
          .run();
        for (const opt of audit.suggestedOptions) {
          await tx
            .insert(questionOptions)
            .values({
              id: `qopt-${crypto.randomUUID()}`,
              questionId,
              label: opt.label,
              optionText: opt.optionText,
              isCorrect: opt.isCorrect,
            })
            .run();
        }
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question.qa_cleanup_applied',
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({
            updatedStem: Boolean(audit.suggestedStem),
            updatedModelAnswer: Boolean(audit.suggestedModelAnswer),
            updatedKeywords: Boolean(audit.suggestedKeywords),
            updatedOptions: Boolean(
              existing.questionType !== 'QROC' && audit.suggestedOptions?.length
            ),
          }),
        })
        .run();
    });

    return {
      questionId,
      status: existing.status === 'published' ? 'in_review' : existing.status,
      stem: nextStem,
      modelAnswer: nextModelAnswer,
      qaAudit: updatedAudit,
    };
  }

  /**
   * 1-click "Séparer en 2 cartes" (non-destructive: zero deletions!):
   * Updates the original card into Card A (top crop) and creates Card B (bottom crop)
   * strictly in `in_review`, both sharing `source_page_image_id` and `source_drive_file_id`.
   */
  async splitMergedQuestion(actorUserId: string, questionId: string) {
    const existing = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();

    if (!existing) {
      throw new QuestionQaAuditError('Question introuvable.', 404, 'QUESTION_NOT_FOUND');
    }

    const audit = parseQaAuditJson(existing.qaAuditJson);
    if (!audit?.splitProposal || audit.splitProposal.length < 2) {
      throw new QuestionQaAuditError(
        "Aucune proposition de séparation en 2 exercices n'est disponible.",
        400,
        'NO_SPLIT_PROPOSAL'
      );
    }

    const [partA, partB] = audit.splitProposal;
    const cropA = serializeSourcePageCrop(partA.cropRect ?? CROP_PRESET_TOP_HALF);
    const cropB = serializeSourcePageCrop(partB.cropRect ?? CROP_PRESET_BOTTOM_HALF);
    const nowIso = new Date().toISOString();
    const hasImage = Boolean(
      (existing.imageUrl && existing.imageUrl.trim().length > 0) ||
        (existing.sourcePageImageId && existing.sourcePageImageId.trim().length > 0)
    );
    const cleanExplanation = hasImage
      ? stripMissingDiagramMarker(existing.explanation)
      : existing.explanation;
    const cardBId = `q-${crypto.randomUUID()}`;
    const baseRef = existing.sourceQuestionRef ?? `split-${existing.id.slice(0, 8)}`;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(questions)
        .set({
          stem: partA.stem,
          modelAnswer: partA.modelAnswer,
          keywordsJson: JSON.stringify(partA.keywords),
          explanation: cleanExplanation,
          sourcePageCropJson: cropA,
          sourceQuestionRef: `${baseRef}-A`,
          status: 'in_review',
          verifiedBy: null,
          verifiedAt: null,
          qaAuditJson: JSON.stringify({
            status: 'aligned',
            reason: 'Carte A issue de la séparation IA (en attente de validation).',
            auditedAt: nowIso,
          } satisfies QaAuditRecord),
          updatedAt: nowIso,
        })
        .where(eq(questions.id, existing.id))
        .run();

      await tx
        .insert(questions)
        .values({
          id: cardBId,
          moduleId: existing.moduleId,
          chapterId: existing.chapterId,
          questionType: existing.questionType,
          scoringMode: existing.scoringMode,
          language: existing.language,
          stem: partB.stem,
          modelAnswer: partB.modelAnswer,
          keywordsJson: JSON.stringify(partB.keywords),
          explanation: cleanExplanation,
          imageUrl: existing.imageUrl,
          sourcePageImageId: existing.sourcePageImageId,
          sourcePageNumber: existing.sourcePageNumber,
          sourceDriveFileId: existing.sourceDriveFileId,
          sourceSecondaryPageImageId: existing.sourceSecondaryPageImageId,
          sourcePageCropJson: cropB,
          hasOfficialCorrige: Boolean(partB.modelAnswer.trim().length > 0 && existing.hasOfficialCorrige),
          difficulty: existing.difficulty,
          sourceDocumentId: existing.sourceDocumentId,
          sourcePage: existing.sourcePage,
          sourceQuestionRef: `${baseRef}-B`,
          status: 'in_review',
          version: 1,
          createdBy: actorUserId,
          qaAuditJson: JSON.stringify({
            status: 'aligned',
            reason: 'Carte B issue de la séparation IA (en attente de validation).',
            auditedAt: nowIso,
          } satisfies QaAuditRecord),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question.qa_split_into_two',
          targetType: 'question',
          targetId: existing.id,
          metadataJson: JSON.stringify({
            cardAId: existing.id,
            cardBId,
            sharedSourcePageImageId: existing.sourcePageImageId,
          }),
        })
        .run();
    });

    return { cardAId: existing.id, cardBId };
  }

  /**
   * 1-click "Retirer le faux corrigé → Sans corrigé (IA)":
   * Clears misaligned `model_answer`, sets `has_official_corrige = false`, keeps the
   * attached image intact, and moves safely to `published` (`sans_corrige`) when the
   * visual-support gate passes (otherwise stays safely in `in_review`).
   */
  async demoteMisalignedToSansCorrige(actorUserId: string, questionId: string) {
    const existing = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();

    if (!existing) {
      throw new QuestionQaAuditError('Question introuvable.', 404, 'QUESTION_NOT_FOUND');
    }

    const hasImage = Boolean(
      (existing.imageUrl && existing.imageUrl.trim().length > 0) ||
        (existing.sourcePageImageId && existing.sourcePageImageId.trim().length > 0)
    );
    const cleanedExplanation = hasImage
      ? stripMissingDiagramMarker(existing.explanation)
      : existing.explanation;

    const existingOpts =
      existing.questionType === 'QROC'
        ? []
        : await this.db
            .select({ optionText: questionOptions.optionText })
            .from(questionOptions)
            .where(eq(questionOptions.questionId, questionId))
            .all();

    const stillMissingDiagram = isQuestionMissingDiagram(
      cleanedExplanation,
      existing.stem,
      existingOpts,
      existing.imageUrl,
      existing.sourcePageImageId,
      existing.questionType
    );
    const nextStatus = stillMissingDiagram ? 'in_review' : 'published';
    const nowIso = new Date().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      if (existing.questionType !== 'QROC') {
        await tx
          .update(questionOptions)
          .set({ isCorrect: false })
          .where(eq(questionOptions.questionId, questionId))
          .run();
      }

      await tx
        .update(questions)
        .set({
          modelAnswer: '',
          hasOfficialCorrige: false,
          explanation: cleanedExplanation,
          status: nextStatus,
          verifiedBy: nextStatus === 'published' ? actorUserId : null,
          verifiedAt: nextStatus === 'published' ? nowIso : null,
          qaAuditJson: JSON.stringify({
            status: 'aligned',
            reason: 'Faux corrigé retiré — basculée vers le pool Sans corrigé officiel (Résolution IA).',
            auditedAt: nowIso,
          } satisfies QaAuditRecord),
          updatedAt: nowIso,
        })
        .where(eq(questions.id, questionId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question.demote_misaligned_to_sans_corrige',
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({
            nextStatus,
            hasImage,
            questionType: existing.questionType,
          }),
        })
        .run();
    });

    return {
      questionId,
      status: nextStatus,
      hasOfficialCorrige: false,
    };
  }
}

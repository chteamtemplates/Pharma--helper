import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import { auditLog, modules, questionOptions, questions } from '../db/schema';
import {
  detectQcmHygieneIssues,
  suggestSafeOcrTypoFixes,
  type HygieneDuplicateGroup,
  type HygieneExternalFacultyItem,
  type HygieneOcrTypoSuggestion,
  type HygieneQcmToQcsCandidate,
} from '../../lib/sourcePageIntegrityHelpers';
import { hasMissingDiagramMarker, hasNeedsVerificationMarker } from '../../lib/questionDiagramHelpers';

export const applyQcmHygieneSchema = z.object({
  retypeToQcsIds: z.array(z.string().trim().min(1)).max(200).optional().default([]),
  applyTypoFixIds: z.array(z.string().trim().min(1)).max(200).optional().default([]),
});

export interface VerifiedInReviewMcqDetail {
  id: string;
  questionType: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  sourcePageNumber: number | null;
  sourceDriveFileId: string | null;
  hasAttachedImage: boolean;
  hasMissingDiagramFlag: boolean;
  verifiedBy: string | null;
  verifiedAt: string | null;
  correctLabels: string[];
  options: Array<{ label: string; optionText: string; isCorrect: boolean }>;
}

export interface QcmHygieneReport {
  totalMcqScanned: number;
  inReviewMcqCount: number;
  verifiedInReviewCount: number;
  verifiedInReviewDetails: VerifiedInReviewMcqDetail[];
  duplicateGroups: HygieneDuplicateGroup[];
  externalFacultyItems: HygieneExternalFacultyItem[];
  qcmToQcsCandidates: HygieneQcmToQcsCandidate[];
  ocrTypoSuggestions: HygieneOcrTypoSuggestion[];
}

function chunkArray<T>(items: ReadonlyArray<T>, size = 180): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export class QcmHygieneService {
  private readonly db: AppDatabase;

  constructor(private readonly dbOrConn: DatabaseOrConnection) {
    this.db = resolveDb(dbOrConn);
  }

  /**
   * Read-only deterministic hygiene scanner for QCM/QCS items:
   * - Exposes exact details of `verified` (`in_review`) QCM/QCS items
   * - Clusters fuzzy near-duplicate stems within each module
   * - Flags external Medicine/Dentistry/PACES provenance items
   * - Suggests singular `QCM -> QCS` retyping and safe OCR typo fixes
   */
  async scanQcmHygiene(): Promise<QcmHygieneReport> {
    const rawRows = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        moduleCode: modules.code,
        stem: questions.stem,
        explanation: questions.explanation,
        sourceQuestionRef: questions.sourceQuestionRef,
        sourcePageNumber: questions.sourcePageNumber,
        sourceDriveFileId: questions.sourceDriveFileId,
        sourcePageImageId: questions.sourcePageImageId,
        imageUrl: questions.imageUrl,
        verifiedBy: questions.verifiedBy,
        verifiedAt: questions.verifiedAt,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(inArray(questions.questionType, ['QCM', 'QCS']))
      .all();

    const activeRows = rawRows.filter((r) => r.status !== 'retired');
    const optsByQ = new Map<
      string,
      Array<{ label: string; optionText: string; isCorrect: boolean }>
    >();

    for (const chunk of chunkArray(activeRows.map((r) => r.id))) {
      const optRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          label: questionOptions.label,
          optionText: questionOptions.optionText,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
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

    const hygieneInputs = activeRows.map((r) => {
      const opts = (optsByQ.get(r.id) ?? []).sort((a, b) => a.label.localeCompare(b.label));
      return {
        id: r.id,
        questionType: r.questionType,
        status: r.status,
        moduleCode: r.moduleCode,
        stem: r.stem,
        sourceQuestionRef: r.sourceQuestionRef ?? null,
        hasCorrectOption: opts.some((o) => o.isCorrect),
        verifiedBy: r.verifiedBy ?? null,
        options: opts,
      };
    });

    const detected = detectQcmHygieneIssues(hygieneInputs);

    const inReviewRows = activeRows.filter((r) => r.status === 'in_review');
    const verifiedInReviewDetails: VerifiedInReviewMcqDetail[] = [];

    for (const r of inReviewRows) {
      const opts = (optsByQ.get(r.id) ?? []).sort((a, b) => a.label.localeCompare(b.label));
      const hasCorrect = opts.some((o) => o.isCorrect);
      const isVerifiedKey = hasCorrect && !hasNeedsVerificationMarker(r.explanation);
      if (!isVerifiedKey) continue;
      verifiedInReviewDetails.push({
        id: r.id,
        questionType: r.questionType,
        moduleCode: r.moduleCode,
        stem: r.stem,
        sourceQuestionRef: r.sourceQuestionRef ?? null,
        sourcePageNumber: r.sourcePageNumber ?? null,
        sourceDriveFileId: r.sourceDriveFileId ?? null,
        hasAttachedImage: Boolean(
          (r.imageUrl && r.imageUrl.trim().length > 0) ||
            (r.sourcePageImageId && r.sourcePageImageId.trim().length > 0)
        ),
        hasMissingDiagramFlag: hasMissingDiagramMarker(r.explanation),
        verifiedBy: r.verifiedBy ?? null,
        verifiedAt: r.verifiedAt ?? null,
        correctLabels: opts.filter((o) => o.isCorrect).map((o) => o.label),
        options: opts,
      });
    }

    return {
      totalMcqScanned: activeRows.length,
      inReviewMcqCount: inReviewRows.length,
      verifiedInReviewCount: verifiedInReviewDetails.length,
      verifiedInReviewDetails,
      duplicateGroups: detected.duplicateGroups,
      externalFacultyItems: detected.externalFacultyItems,
      qcmToQcsCandidates: detected.qcmToQcsCandidates,
      ocrTypoSuggestions: detected.ocrTypoSuggestions,
    };
  }

  /**
   * Applies ONLY admin-selected `QCM -> QCS` type corrections and safe OCR typo fixes
   * strictly on `in_review` items. Zero deletions, zero auto-publishing.
   */
  async applyHygieneFixes(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{ retypedCount: number; typoFixedCount: number }> {
    const parsed = applyQcmHygieneSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new Error(parsed.error.issues[0]?.message ?? 'Invalid hygiene fix payload');
    }

    const { retypeToQcsIds, applyTypoFixIds } = parsed.data;
    const nowIso = new Date().toISOString();
    let retypedCount = 0;
    let typoFixedCount = 0;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      if (retypeToQcsIds.length > 0) {
        const rows = await tx
          .select({ id: questions.id })
          .from(questions)
          .where(
            and(
              inArray(questions.id, retypeToQcsIds),
              eq(questions.status, 'in_review'),
              eq(questions.questionType, 'QCM')
            )
          )
          .all();
        for (const r of rows) {
          await tx
            .update(questions)
            .set({ questionType: 'QCS', updatedAt: nowIso })
            .where(eq(questions.id, r.id))
            .run();
          retypedCount += 1;
        }
      }

      if (applyTypoFixIds.length > 0) {
        const rows = await tx
          .select({ id: questions.id, stem: questions.stem })
          .from(questions)
          .where(
            and(
              inArray(questions.id, applyTypoFixIds),
              eq(questions.status, 'in_review'),
              inArray(questions.questionType, ['QCM', 'QCS'])
            )
          )
          .all();
        for (const r of rows) {
          const fix = suggestSafeOcrTypoFixes(r.stem);
          if (fix.fixesApplied.length > 0 && fix.suggestedStem !== r.stem.trim()) {
            await tx
              .update(questions)
              .set({ stem: fix.suggestedStem, updatedAt: nowIso })
              .where(eq(questions.id, r.id))
              .run();
            typoFixedCount += 1;
          }
        }
      }

      if (retypedCount > 0 || typoFixedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_13_qcm_hygiene_apply',
            targetType: 'question_bank',
            targetId: 'in_review_mcq',
            metadataJson: JSON.stringify({
              retypedCount,
              typoFixedCount,
              retypeToQcsIds: retypeToQcsIds.slice(0, 50),
              applyTypoFixIds: applyTypoFixIds.slice(0, 50),
            }),
          })
          .run();
      }
    });

    return { retypedCount, typoFixedCount };
  }
}

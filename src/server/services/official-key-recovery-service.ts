import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  auditLog,
  documents,
  driveDiscoveryItems,
  modules,
  questionOptions,
  questions,
  settings,
} from '../db/schema';
import { computeFilenameSimilarity } from '../../lib/sourcePageIntegrityHelpers';
import {
  buildExplanationAfterOfficialKeyRecovery,
  colorSaturationSpread,
  computeFileChannelDiagnostics,
  extractQuestionBlockKey,
  extractQuestionNumberFromRef,
  extractRgbColoredOptionKeysFromPage,
  extractTrailingAnswerGridsWithGuards,
  formatOfficialKeyProvenanceTag,
  isNearWhiteHex,
  isStaleUnextractedExplanationPlaceholder,
  isUnscopedOrMismatchedGridExplanation,
  normalizeLettersArray,
  normalizeSectionSlug,
  parsePdfColorArgToHex,
  reconcileRecoveredKeysForQuestions,
  suggestSectionsForUnmappedGridBlocks,
  type AnswerLetter,
  type ColoredTextSpan,
  type FileChannelDiagnostics,
  type GridBlockManualMapping,
  type KeyRecoveryCategory,
  type KeyRecoveryMatchResult,
  type RejectedGridBlock,
} from '../../lib/officialKeyRecoveryHelpers';
import { extractDriveFileIdFromStorageKey } from './source-page-service';
import { MAX_INSPECTED_FILE_BYTES } from './drive-document-parser';

export class OfficialKeyRecoveryError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'OFFICIAL_KEY_RECOVERY_ERROR'
  ) {
    super(message);
  }
}

export const previewOfficialKeyRecoverySchema = z.object({
  googleAccessToken: z.string().trim().optional(),
  sourceFilter: z.string().trim().max(200).optional(),
  includePublished: z.boolean().optional().default(false),
  maxFiles: z.coerce.number().int().min(1).max(20).optional().default(10),
  /** Optional pre-extracted pages for deterministic unit/integration testing without Drive fetch. */
  preExtractedByDriveFileId: z
    .record(
      z.string(),
      z.object({
        pageTexts: z.array(z.string()),
        pageSpans: z
          .array(
            z.array(
              z.object({
                str: z.string(),
                x: z.number(),
                y: z.number(),
                width: z.number().optional(),
                height: z.number().optional(),
                colorHex: z.string(),
                highlightHex: z.string().nullable().optional(),
                fontName: z.string().optional(),
              })
            )
          )
          .optional(),
      })
    )
    .optional(),
});

export const applyOfficialKeyRecoverySchema = z.object({
  allowOverwritePublished: z.boolean().optional().default(false),
  items: z
    .array(
      z.object({
        questionId: z.string().trim().min(1),
        letters: z.array(z.enum(['A', 'B', 'C', 'D', 'E'])).min(1).max(5),
        category: z.enum([
          'official_consensus',
          'rgb_only_high',
          'grid_only_high',
          'key_conflict',
          'ambiguous_blocked',
          'no_key_found',
        ]),
        gridPageNumber: z.number().int().positive().nullable().optional(),
        gridSectionSlug: z.string().trim().max(80).nullable().optional(),
        rgbHex: z.string().trim().max(16).nullable().optional(),
        rgbPageNumber: z.number().int().positive().nullable().optional(),
        retypeToQcm: z.boolean().optional().default(false),
      })
    )
    .min(1)
    .max(500),
});

export interface AmbiguousGridBlockDto {
  blockId: string;
  pageNumber: number;
  minQ: number | null;
  maxQ: number | null;
  entryCount: number;
  samplePairs: string[];
  surroundingTextAbove: string;
  surroundingTextBelow: string;
  entries: Array<{ questionNumber: string; letters: AnswerLetter[] }>;
  driveViewUrl: string | null;
  skippedEntriesCount?: number;
  suggestedSectionSlug?: string | null;
  suggestionConfidence?: 'high' | 'medium' | 'none';
  suggestionEvidenceHeading?: string | null;
  suggestionReason?: string | null;
  isContinuationOfPage?: number | null;
}

export interface CandidateSectionSummaryDto {
  slug: string;
  label: string;
  questionCount: number;
  keyedCount: number;
  minPage: number | null;
  maxPage: number | null;
  minQ: number | null;
  maxQ: number | null;
}

export interface PdfRecoveryFileReport {
  sourceLabel: string;
  driveFileId: string | null;
  driveFileName: string | null;
  moduleCode: string | null;
  numPages: number;
  questionCount: number;
  validGridPages: number[];
  rejectedFalsePositives: RejectedGridBlock[];
  rgbCandidateCount: number;
  rgbRejectedCount: number;
  dominantBodyColorHex: string | null;
  error?: string;
  counts: {
    officialConsensus: number;
    rgbOnlyHigh: number;
    gridOnlyHigh: number;
    keyConflict: number;
    ambiguousBlocked: number;
    rejectedFalsePositives: number;
    typeMismatchMultiKey: number;
    noKeyFound: number;
  };
  channelDiagnostics?: FileChannelDiagnostics;
  ambiguousGridBlocks?: AmbiguousGridBlockDto[];
  candidateSections?: CandidateSectionSummaryDto[];
  items: KeyRecoveryMatchResult[];
}

export interface OfficialKeyRecoveryPreviewReport {
  driveConnected: boolean;
  totalFilesScanned: number;
  totalQuestionsEvaluated: number;
  totals: {
    officialConsensus: number;
    rgbOnlyHigh: number;
    gridOnlyHigh: number;
    keyConflict: number;
    ambiguousBlocked: number;
    rejectedFalsePositives: number;
    typeMismatchMultiKey: number;
    noKeyFound: number;
  };
  files: PdfRecoveryFileReport[];
}

type AffineMatrix = [number, number, number, number, number, number];

function mulMatrix(m1: AffineMatrix, m2: AffineMatrix): AffineMatrix {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function applyPoint(m: AffineMatrix, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

/**
 * Normalizes PDF affine matrix args across pdfjs versions:
 * - pdfjs 3.x/4.x: `[a, b, c, d, e, f]`
 * - pdfjs 6.x: `[Float32Array([a, b, c, d, e, f])]`
 */
function extractMatrix6(args: ReadonlyArray<unknown>): AffineMatrix | null {
  if (!args || args.length === 0) return null;
  if (args.length >= 6) {
    const m: AffineMatrix = [
      Number(args[0]),
      Number(args[1]),
      Number(args[2]),
      Number(args[3]),
      Number(args[4]),
      Number(args[5]),
    ];
    return m.every(Number.isFinite) ? m : null;
  }
  const first = args[0];
  if (first && typeof first === 'object' && 'length' in first) {
    const arr = first as ArrayLike<number>;
    if (arr.length >= 6) {
      const m: AffineMatrix = [
        Number(arr[0]),
        Number(arr[1]),
        Number(arr[2]),
        Number(arr[3]),
        Number(arr[4]),
        Number(arr[5]),
      ];
      return m.every(Number.isFinite) ? m : null;
    }
  }
  return null;
}

interface TextColorOp {
  x: number;
  y: number;
  colorHex: string;
}

interface HighlightRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  colorHex: string;
}

/**
 * Extracts per-page Unicode text lines AND per-run RGB fill color / highlight rect metadata
 * using `pdfjs-dist/legacy/build/pdf.mjs` operator list graphics-state tracking aligned
 * against `page.getTextContent()` coordinates. Zero AI calls.
 */
export async function extractPdfPagesWithColorsFromBuffer(bytes: Uint8Array): Promise<{
  numPages: number;
  pageTexts: string[];
  pageSpans: ColoredTextSpan[][];
}> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({ data: bytes, verbosity: 0 });
  const doc = await loadingTask.promise;
  const OPS = (pdfjs as unknown as { OPS?: Record<string, number> }).OPS ?? {};

  try {
    const pageTexts: string[] = [];
    const pageSpans: ColoredTextSpan[][] = [];

    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rawItems = tc.items as Array<{
        str?: string;
        hasEOL?: boolean;
        transform?: number[];
        width?: number;
        height?: number;
        fontName?: string;
      }>;

      // Reconstruct clean page text preserving newlines
      const textLines: string[] = [];
      let lineBuf = '';
      for (const it of rawItems) {
        lineBuf += it.str ?? '';
        if (it.hasEOL) {
          textLines.push(lineBuf.trim());
          lineBuf = '';
        } else {
          lineBuf += ' ';
        }
      }
      if (lineBuf.trim()) textLines.push(lineBuf.trim());
      pageTexts.push(textLines.join('\n'));

      // Graphics-state operator list pass to capture exact RGB fill colors and highlight boxes
      const textOps: TextColorOp[] = [];
      const highlightRects: HighlightRect[] = [];

      try {
        const opList = await page.getOperatorList();
        const fnArray = opList.fnArray ?? [];
        const argsArray = opList.argsArray ?? [];

        interface GfxState {
          ctm: AffineMatrix;
          fillHex: string;
          leading: number;
        }
        const stack: GfxState[] = [];
        let state: GfxState = {
          ctm: [1, 0, 0, 1, 0, 0],
          fillHex: '#000000',
          leading: 0,
        };
        let tm: AffineMatrix = [1, 0, 0, 1, 0, 0];
        let tlm: AffineMatrix = [1, 0, 0, 1, 0, 0];
        let pendingRect: { x: number; y: number; w: number; h: number } | null = null;

        const recordPendingRect = () => {
          if (!pendingRect) return;
          const { x, y, w, h } = pendingRect;
          pendingRect = null;
          if (isNearWhiteHex(state.fillHex)) return;
          // Accept chromatic highlights OR distinct tinted background strips (spread >= 20)
          if (colorSaturationSpread(state.fillHex) < 20) return;
          const p1 = applyPoint(state.ctm, x, y);
          const p2 = applyPoint(state.ctm, x + w, y + h);
          const x1 = Math.min(p1.x, p2.x);
          const x2 = Math.max(p1.x, p2.x);
          const y1 = Math.min(p1.y, p2.y);
          const y2 = Math.max(p1.y, p2.y);
          const rw = x2 - x1;
          const rh = y2 - y1;
          if (rw >= 25 && rh >= 6 && rh <= 38) {
            highlightRects.push({ x1, y1, x2, y2, colorHex: state.fillHex });
          }
        };

        const recordBboxHighlight = (minX: number, minY: number, maxX: number, maxY: number) => {
          if (isNearWhiteHex(state.fillHex)) return;
          if (colorSaturationSpread(state.fillHex) < 20) return;
          if (![minX, minY, maxX, maxY].every(Number.isFinite)) return;
          const p1 = applyPoint(state.ctm, minX, minY);
          const p2 = applyPoint(state.ctm, maxX, maxY);
          const x1 = Math.min(p1.x, p2.x);
          const x2 = Math.max(p1.x, p2.x);
          const y1 = Math.min(p1.y, p2.y);
          const y2 = Math.max(p1.y, p2.y);
          const rw = x2 - x1;
          const rh = y2 - y1;
          if (rw >= 25 && rh >= 6 && rh <= 38) {
            highlightRects.push({ x1, y1, x2, y2, colorHex: state.fillHex });
          }
        };

        const isFillPaintOp = (op: number) =>
          op === OPS.fill ||
          op === OPS.eoFill ||
          op === OPS.fillStroke ||
          op === OPS.eoFillStroke ||
          op === OPS.closeFillStroke ||
          op === OPS.closeEOFillStroke;

        for (let k = 0; k < fnArray.length; k += 1) {
          const fn = fnArray[k];
          const args = (argsArray[k] ?? []) as unknown[];

          if (fn === OPS.save) {
            stack.push({ ctm: [...state.ctm] as AffineMatrix, fillHex: state.fillHex, leading: state.leading });
          } else if (fn === OPS.restore) {
            const popped = stack.pop();
            if (popped) state = popped;
          } else if (fn === OPS.paintFormXObjectBegin) {
            stack.push({ ctm: [...state.ctm] as AffineMatrix, fillHex: state.fillHex, leading: state.leading });
            const fm = args.length > 0 ? extractMatrix6([args[0]]) : null;
            if (fm) state.ctm = mulMatrix(fm, state.ctm);
          } else if (fn === OPS.paintFormXObjectEnd) {
            const popped = stack.pop();
            if (popped) state = popped;
          } else if (fn === OPS.transform) {
            const inc = extractMatrix6(args);
            if (inc) {
              state.ctm = mulMatrix(inc, state.ctm);
            }
          } else if (fn === OPS.setFillRGBColor) {
            const hex = parsePdfColorArgToHex('rgb', args);
            if (hex) state.fillHex = hex;
          } else if (fn === OPS.setFillGray) {
            const hex = parsePdfColorArgToHex('gray', args);
            if (hex) state.fillHex = hex;
          } else if (fn === OPS.setFillCMYKColor) {
            const hex = parsePdfColorArgToHex('cmyk', args);
            if (hex) state.fillHex = hex;
          } else if (fn === OPS.beginText) {
            tm = [1, 0, 0, 1, 0, 0];
            tlm = [1, 0, 0, 1, 0, 0];
          } else if (fn === OPS.setTextMatrix) {
            const m = extractMatrix6(args);
            if (m) {
              tm = m;
              tlm = [...m] as AffineMatrix;
            }
          } else if (fn === OPS.setLeading && args.length >= 1) {
            const val = Number(args[0]);
            if (Number.isFinite(val)) state.leading = val;
          } else if (fn === OPS.moveText && args.length >= 2) {
            const tx = Number(args[0]);
            const ty = Number(args[1]);
            if (Number.isFinite(tx) && Number.isFinite(ty)) {
              tlm = mulMatrix([1, 0, 0, 1, tx, ty], tlm);
              tm = [...tlm] as AffineMatrix;
            }
          } else if (fn === OPS.setLeadingMoveText && args.length >= 2) {
            const tx = Number(args[0]);
            const ty = Number(args[1]);
            if (Number.isFinite(tx) && Number.isFinite(ty)) {
              state.leading = -ty;
              tlm = mulMatrix([1, 0, 0, 1, tx, ty], tlm);
              tm = [...tlm] as AffineMatrix;
            }
          } else if (fn === OPS.nextLine) {
            tlm = mulMatrix([1, 0, 0, 1, 0, -state.leading], tlm);
            tm = [...tlm] as AffineMatrix;
          } else if (
            fn === OPS.showText ||
            fn === OPS.showSpacedText ||
            fn === OPS.nextLineShowText ||
            fn === OPS.nextLineSetSpacingShowText
          ) {
            if (fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
              tlm = mulMatrix([1, 0, 0, 1, 0, -state.leading], tlm);
              tm = [...tlm] as AffineMatrix;
            }
            const combined = mulMatrix(tm, state.ctm);
            const pt = applyPoint(combined, 0, 0);
            textOps.push({ x: pt.x, y: pt.y, colorHex: state.fillHex });
          } else if (fn === OPS.rectangle && args.length >= 4) {
            const rx = Number(args[0]);
            const ry = Number(args[1]);
            const rw = Number(args[2]);
            const rh = Number(args[3]);
            if ([rx, ry, rw, rh].every(Number.isFinite)) {
              pendingRect = { x: rx, y: ry, w: rw, h: rh };
            }
          } else if (fn === OPS.constructPath && args.length >= 2) {
            // pdfjs 6.x format: [paintOpNumber, [Float32Array(path)], Float32Array([minX, minY, maxX, maxY])]
            if (typeof args[0] === 'number' && isFillPaintOp(args[0])) {
              const bbox = args[2] as ArrayLike<number> | undefined;
              if (bbox && typeof bbox === 'object' && 'length' in bbox && bbox.length >= 4) {
                recordBboxHighlight(
                  Number(bbox[0]),
                  Number(bbox[1]),
                  Number(bbox[2]),
                  Number(bbox[3])
                );
              }
              pendingRect = null;
            } else {
              // Legacy pdfjs 3.x/4.x format: [subOps, subArgs]
              const subOps = args[0] as number[];
              const subArgs = args[1] as number[];
              if (
                Array.isArray(subOps) &&
                Array.isArray(subArgs) &&
                subOps.length === 1 &&
                subOps[0] === OPS.rectangle &&
                subArgs.length >= 4
              ) {
                pendingRect = {
                  x: Number(subArgs[0]),
                  y: Number(subArgs[1]),
                  w: Number(subArgs[2]),
                  h: Number(subArgs[3]),
                };
              } else {
                pendingRect = null;
              }
            }
          } else if (isFillPaintOp(fn)) {
            recordPendingRect();
          } else if (fn === OPS.stroke || fn === OPS.endPath) {
            pendingRect = null;
          }
        }
      } catch {
        // Gracefully fall back to default black spans if operator list is malformed
      }

      // Align decoded getTextContent() items with closest captured textOps & highlightRects
      const spans: ColoredTextSpan[] = [];
      for (const it of rawItems) {
        const str = it.str ?? '';
        if (!str || str.trim().length === 0) continue;
        const tr = it.transform ?? [1, 0, 0, 1, 0, 0];
        const tx = Number(tr[4] ?? 0);
        const ty = Number(tr[5] ?? 0);
        const width = Number(it.width ?? str.length * 4.5);
        const height = Number(it.height ?? 10);

        let bestHex = '#000000';
        let bestDist = Infinity;
        for (const op of textOps) {
          const dy = Math.abs(op.y - ty);
          if (dy > 5.0) continue;
          const dx = Math.abs(op.x - tx);
          if (dx > 22) continue;
          const d = dy * 3 + dx;
          if (d < bestDist) {
            bestDist = d;
            bestHex = op.colorHex;
          }
        }
        // Fallback: if exact x missed (multi-span line), inherit nearest op on same baseline y
        if (bestDist === Infinity) {
          for (const op of textOps) {
            const dy = Math.abs(op.y - ty);
            if (dy <= 3.5 && op.x <= tx + 4) {
              const d = Math.abs(tx - op.x);
              if (d < bestDist) {
                bestDist = d;
                bestHex = op.colorHex;
              }
            }
          }
        }

        const cx = tx + Math.max(width, 4) * 0.45;
        const cy = ty + Math.max(height, 6) * 0.35;
        let hlHex: string | null = null;
        for (const rect of highlightRects) {
          if (cx >= rect.x1 - 2 && cx <= rect.x2 + 2 && cy >= rect.y1 - 2 && cy <= rect.y2 + 2) {
            hlHex = rect.colorHex;
            break;
          }
        }

        spans.push({
          str,
          x: tx,
          y: ty,
          width,
          height,
          colorHex: bestHex,
          highlightHex: hlHex,
          fontName: it.fontName,
        });
      }

      pageSpans.push(spans);
    }

    return { numPages: doc.numPages, pageTexts, pageSpans };
  } finally {
    await loadingTask.destroy();
  }
}

export class OfficialKeyRecoveryService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.db = resolveDb(dbOrConn);
  }

  /**
   * Read-only dry-run official key recovery across linked Drive PDFs.
   * Zero DB writes, zero Gemini API calls.
   */
  async previewOfficialKeyRecovery(rawInput: unknown): Promise<OfficialKeyRecoveryPreviewReport> {
    const parsed = previewOfficialKeyRecoverySchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OfficialKeyRecoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid key recovery preview parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { googleAccessToken, sourceFilter, includePublished, maxFiles, preExtractedByDriveFileId } =
      parsed.data;
    const hasToken = Boolean(googleAccessToken && googleAccessToken.trim().length > 0);

    const allMcqs = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        moduleCode: modules.code,
        stem: questions.stem,
        sourceDocumentId: questions.sourceDocumentId,
        sourceDriveFileId: questions.sourceDriveFileId,
        sourcePageNumber: questions.sourcePageNumber,
        sourceQuestionRef: questions.sourceQuestionRef,
        explanation: questions.explanation,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(inArray(questions.questionType, ['QCM', 'QCS']))
      .all();

    const scopedMcqs = allMcqs.filter((q) => {
      if (q.status === 'retired') return false;
      if (!includePublished && q.status === 'published') return false;
      return true;
    });

    const qIds = scopedMcqs.map((q) => q.id);
    const optsByQ = new Map<string, Array<{ label: string; optionText: string; isCorrect: boolean }>>();
    for (let i = 0; i < qIds.length; i += 180) {
      const chunk = qIds.slice(i, i + 180);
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

    const docIds = Array.from(
      new Set(scopedMcqs.map((q) => q.sourceDocumentId).filter((id): id is string => Boolean(id)))
    );
    const docMap = new Map<string, { title: string; storageKey: string | null }>();
    for (let i = 0; i < docIds.length; i += 180) {
      const chunk = docIds.slice(i, i + 180);
      const docs = await this.db
        .select({ id: documents.id, title: documents.title, storageKey: documents.storageKey })
        .from(documents)
        .where(inArray(documents.id, chunk))
        .all();
      for (const d of docs) docMap.set(d.id, { title: d.title, storageKey: d.storageKey });
    }

    const driveItems = await this.db
      .select({
        driveFileId: driveDiscoveryItems.driveFileId,
        name: driveDiscoveryItems.name,
        moduleLabel: driveDiscoveryItems.moduleLabel,
      })
      .from(driveDiscoveryItems)
      .where(eq(driveDiscoveryItems.itemKind, 'file'))
      .all();

    const driveById = new Map<string, { name: string; moduleLabel: string | null }>();
    for (const d of driveItems) {
      if (!driveById.has(d.driveFileId)) {
        driveById.set(d.driveFileId, { name: d.name, moduleLabel: d.moduleLabel });
      }
    }

    // Group questions by source PDF
    const groups = new Map<
      string,
      {
        sourceLabel: string;
        driveFileId: string | null;
        moduleCode: string | null;
        questions: typeof scopedMcqs;
      }
    >();

    for (const q of scopedMcqs) {
      const beforeHash = (q.sourceQuestionRef ?? '').split('#')[0]?.trim() || '';
      const doc = q.sourceDocumentId ? docMap.get(q.sourceDocumentId) : undefined;
      const sourceLabel = beforeHash || doc?.title || 'Sans référence';
      if (sourceFilter && !sourceLabel.toLowerCase().includes(sourceFilter.toLowerCase())) {
        continue;
      }

      let driveFileId =
        q.sourceDriveFileId ?? extractDriveFileIdFromStorageKey(doc?.storageKey) ?? null;
      if (!driveFileId && sourceLabel !== 'Sans référence') {
        let bestId: string | null = null;
        let bestSim = 0;
        for (const d of driveItems) {
          const sim = computeFilenameSimilarity(sourceLabel, d.name);
          if (sim >= 0.72 && sim > bestSim) {
            bestSim = sim;
            bestId = d.driveFileId;
          }
        }
        driveFileId = bestId;
      }

      const g = groups.get(sourceLabel);
      if (g) {
        g.questions.push(q);
        if (!g.driveFileId && driveFileId) g.driveFileId = driveFileId;
      } else {
        groups.set(sourceLabel, {
          sourceLabel,
          driveFileId,
          moduleCode: q.moduleCode,
          questions: [q],
        });
      }
    }

    const sortedGroups = Array.from(groups.values())
      .sort((a, b) => b.questions.length - a.questions.length)
      .slice(0, maxFiles);

    const fileReports: PdfRecoveryFileReport[] = [];
    const totals = {
      officialConsensus: 0,
      rgbOnlyHigh: 0,
      gridOnlyHigh: 0,
      keyConflict: 0,
      ambiguousBlocked: 0,
      rejectedFalsePositives: 0,
      typeMismatchMultiKey: 0,
      noKeyFound: 0,
    };
    const allPersistedMappings = await this.loadGridBlockMappings();

    for (const g of sortedGroups) {
      const driveMeta = g.driveFileId ? driveById.get(g.driveFileId) : undefined;
      const emptyCounts = {
        officialConsensus: 0,
        rgbOnlyHigh: 0,
        gridOnlyHigh: 0,
        keyConflict: 0,
        ambiguousBlocked: 0,
        rejectedFalsePositives: 0,
        typeMismatchMultiKey: 0,
        noKeyFound: g.questions.length,
      };

      const pre = g.driveFileId ? preExtractedByDriveFileId?.[g.driveFileId] : undefined;
      if (!g.driveFileId || (!hasToken && !pre)) {
        fileReports.push({
          sourceLabel: g.sourceLabel,
          driveFileId: g.driveFileId,
          driveFileName: driveMeta?.name ?? null,
          moduleCode: g.moduleCode,
          numPages: 0,
          questionCount: g.questions.length,
          validGridPages: [],
          rejectedFalsePositives: [],
          rgbCandidateCount: 0,
          rgbRejectedCount: 0,
          dominantBodyColorHex: null,
          error: !g.driveFileId
            ? 'Fichier Drive introuvable pour cette source.'
            : 'Connexion Google Drive requise pour inspecter le PDF.',
          counts: emptyCounts,
          items: [],
        });
        totals.noKeyFound += g.questions.length;
        continue;
      }

      try {
        let numPages = 0;
        let pageTexts: string[] = [];
        let pageSpans: ColoredTextSpan[][] = [];

        if (pre) {
          pageTexts = pre.pageTexts;
          pageSpans = (pre.pageSpans ?? []) as ColoredTextSpan[][];
          numPages = Math.max(pageTexts.length, pageSpans.length);
        } else if (googleAccessToken) {
          const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(g.driveFileId)}?alt=media`;
          const res = await this.fetchImpl(url, {
            headers: { Authorization: `Bearer ${googleAccessToken}` },
          });
          if (!res.ok) {
            if (res.status === 401) {
              throw new OfficialKeyRecoveryError('Google Drive token expired', 401, 'DRIVE_TOKEN_EXPIRED');
            }
            throw new Error(`HTTP ${res.status}`);
          }
          const ab = await res.arrayBuffer();
          if (ab.byteLength > MAX_INSPECTED_FILE_BYTES) {
            throw new Error('Fichier PDF > 20 Mo');
          }
          const extracted = await extractPdfPagesWithColorsFromBuffer(new Uint8Array(ab));
          numPages = extracted.numPages;
          pageTexts = extracted.pageTexts;
          pageSpans = extracted.pageSpans;
        }

        // Channel A: RGB/highlight options across pages
        const allRgbCandidates = [];
        let rgbRejectedCount = 0;
        let dominantBodyColorHex: string | null = null;
        for (let i = 0; i < pageSpans.length; i += 1) {
          const pageRes = extractRgbColoredOptionKeysFromPage({
            pageNumber: i + 1,
            spans: pageSpans[i] ?? [],
          });
          if (!dominantBodyColorHex && pageRes.dominantBodyColorHex) {
            dominantBodyColorHex = pageRes.dominantBodyColorHex;
          }
          allRgbCandidates.push(...pageRes.candidates);
          rgbRejectedCount += pageRes.rejectedBlocks.length;
        }

        // Channel B: Trailing/embedded answer-key grids with Anti-All-A guard
        const gridResult = extractTrailingAnswerGridsWithGuards(pageTexts);

        // Compute per-file block count for accurate alreadyKeyedValid checking
        const distinctBlocksInFile = new Set(
          g.questions.map((q) => extractQuestionBlockKey(q.sourceQuestionRef))
        );
        const isMultiBlockFile = distinctBlocksInFile.size >= 2;

        // Extract persisted manual grid block mappings for this driveFileId
        const fileManualMappings: Record<string, GridBlockManualMapping> = {};
        const keyPrefix = `${g.driveFileId}::`;
        for (const [k, val] of Object.entries(allPersistedMappings)) {
          if (k.startsWith(keyPrefix)) {
            fileManualMappings[k.slice(keyPrefix.length)] = {
              sectionSlug: val.sectionSlug,
              status: val.status,
            };
          }
        }

        const qInputs = g.questions.map((q) => {
          const opts = optsByQ.get(q.id) ?? [];
          const hasCorrectOpt = opts.some((o) => o.isCorrect);
          const exp = q.explanation ?? '';
          const unscopedCheck = isUnscopedOrMismatchedGridExplanation({
            explanation: exp,
            sourceQuestionRef: q.sourceQuestionRef,
            isMultiBlockSource: isMultiBlockFile,
          });
          const alreadyKeyedValid =
            hasCorrectOpt &&
            !/\[answer_key_needs_verification\]/i.test(exp) &&
            !unscopedCheck.isFlagged;
          return {
            id: q.id,
            questionType: q.questionType,
            status: q.status,
            moduleCode: q.moduleCode,
            stem: q.stem,
            sourceQuestionRef: q.sourceQuestionRef,
            sourcePageNumber: q.sourcePageNumber,
            sourceDriveFileId: q.sourceDriveFileId,
            options: opts,
            alreadyKeyedValid,
          };
        });

        const matchedItems = reconcileRecoveredKeysForQuestions({
          questions: qInputs,
          rgbCandidates: allRgbCandidates,
          gridResult,
          manualBlockMappings: fileManualMappings,
        });

        const counts = {
          officialConsensus: 0,
          rgbOnlyHigh: 0,
          gridOnlyHigh: 0,
          keyConflict: 0,
          ambiguousBlocked: 0,
          rejectedFalsePositives: gridResult.rejectedBlocks.length,
          typeMismatchMultiKey: 0,
          noKeyFound: 0,
        };

        for (const it of matchedItems) {
          if (it.typeMismatchMultiKey) counts.typeMismatchMultiKey += 1;
          switch (it.category) {
            case 'official_consensus':
              counts.officialConsensus += 1;
              break;
            case 'rgb_only_high':
              counts.rgbOnlyHigh += 1;
              break;
            case 'grid_only_high':
              counts.gridOnlyHigh += 1;
              break;
            case 'key_conflict':
              counts.keyConflict += 1;
              break;
            case 'ambiguous_blocked':
              counts.ambiguousBlocked += 1;
              break;
            default:
              counts.noKeyFound += 1;
              break;
          }
        }

        totals.officialConsensus += counts.officialConsensus;
        totals.rgbOnlyHigh += counts.rgbOnlyHigh;
        totals.gridOnlyHigh += counts.gridOnlyHigh;
        totals.keyConflict += counts.keyConflict;
        totals.ambiguousBlocked += counts.ambiguousBlocked;
        totals.rejectedFalsePositives += counts.rejectedFalsePositives;
        totals.typeMismatchMultiKey += counts.typeMismatchMultiKey;
        totals.noKeyFound += counts.noKeyFound;

        const channelDiagnostics = computeFileChannelDiagnostics({
          rgbCandidates: allRgbCandidates,
          rgbRejectedCount,
          gridResult,
          matchedItems,
        });

        // Phase 9.18: Collect candidate sections & unbound/non-ignored grid blocks for the 1-Click Grid Block Mapper
        const sectionMap = new Map<string, CandidateSectionSummaryDto>();
        for (const q of g.questions) {
          const blkKey = extractQuestionBlockKey(q.sourceQuestionRef);
          const slug = normalizeSectionSlug(blkKey) ?? blkKey;
          const existing = sectionMap.get(slug) ?? {
            slug,
            label: blkKey,
            questionCount: 0,
            keyedCount: 0,
            minPage: null,
            maxPage: null,
            minQ: null,
            maxQ: null,
          };
          existing.questionCount += 1;
          const opts = optsByQ.get(q.id) ?? [];
          if (opts.some((o) => o.isCorrect) && !/\[answer_key_needs_verification\]/i.test(q.explanation ?? '')) {
            existing.keyedCount += 1;
          }
          if (q.sourcePageNumber && Number.isFinite(q.sourcePageNumber)) {
            existing.minPage = existing.minPage === null ? q.sourcePageNumber : Math.min(existing.minPage, q.sourcePageNumber);
            existing.maxPage = existing.maxPage === null ? q.sourcePageNumber : Math.max(existing.maxPage, q.sourcePageNumber);
          }
          const qnStr = extractQuestionNumberFromRef(q.sourceQuestionRef);
          const qn = qnStr ? parseInt(qnStr, 10) : NaN;
          if (Number.isFinite(qn)) {
            existing.minQ = existing.minQ === null ? qn : Math.min(existing.minQ, qn);
            existing.maxQ = existing.maxQ === null ? qn : Math.max(existing.maxQ, qn);
          }
          sectionMap.set(slug, existing);
        }
        const candidateSections = Array.from(sectionMap.values()).sort(
          (a, b) => (a.minPage ?? 9999) - (b.minPage ?? 9999) || a.slug.localeCompare(b.slug)
        );
        const blockSuggestions = suggestSectionsForUnmappedGridBlocks({
          gridBlocks: gridResult.gridBlocks ?? [],
          pageTexts,
          candidateSections,
        });
        const ambiguousGridBlocks: AmbiguousGridBlockDto[] = (gridResult.gridBlocks ?? [])
          .filter((gb) => !gb.resolvedScopeSource && !gb.isIgnored)
          .map((gb) => {
            const sug = blockSuggestions.get(gb.blockId);
            return {
              blockId: gb.blockId,
              pageNumber: gb.pageNumber,
              minQ: gb.minQ,
              maxQ: gb.maxQ,
              entryCount: gb.entryCount,
              samplePairs: gb.samplePairs ?? [],
              surroundingTextAbove: gb.surroundingTextAbove ?? '',
              surroundingTextBelow: gb.surroundingTextBelow ?? '',
              entries: (gb.entries ?? []).map((e) => ({
                questionNumber: e.questionNumber,
                letters: e.letters,
              })),
              driveViewUrl: g.driveFileId
                ? `https://drive.google.com/file/d/${encodeURIComponent(g.driveFileId)}/view#page=${gb.pageNumber}`
                : null,
              skippedEntriesCount: gb.skippedEntriesCount ?? 0,
              suggestedSectionSlug: sug?.suggestedSectionSlug ?? null,
              suggestionConfidence: sug?.suggestionConfidence ?? 'none',
              suggestionEvidenceHeading: sug?.suggestionEvidenceHeading ?? null,
              suggestionReason: sug?.suggestionReason ?? null,
              isContinuationOfPage: sug?.isContinuationOfPage ?? null,
            };
          });

        fileReports.push({
          sourceLabel: g.sourceLabel,
          driveFileId: g.driveFileId,
          driveFileName: driveMeta?.name ?? null,
          moduleCode: g.moduleCode,
          numPages,
          questionCount: g.questions.length,
          validGridPages: gridResult.validGridPages,
          rejectedFalsePositives: gridResult.rejectedBlocks,
          rgbCandidateCount: allRgbCandidates.length,
          rgbRejectedCount,
          dominantBodyColorHex,
          counts,
          channelDiagnostics,
          ambiguousGridBlocks,
          candidateSections,
          items: matchedItems,
        });
      } catch (err) {
        if (err instanceof OfficialKeyRecoveryError && err.code === 'DRIVE_TOKEN_EXPIRED') {
          throw err;
        }
        fileReports.push({
          sourceLabel: g.sourceLabel,
          driveFileId: g.driveFileId,
          driveFileName: driveMeta?.name ?? null,
          moduleCode: g.moduleCode,
          numPages: 0,
          questionCount: g.questions.length,
          validGridPages: [],
          rejectedFalsePositives: [],
          rgbCandidateCount: 0,
          rgbRejectedCount: 0,
          dominantBodyColorHex: null,
          error: err instanceof Error ? err.message : 'Erreur inspection PDF',
          counts: emptyCounts,
          items: [],
        });
        totals.noKeyFound += g.questions.length;
      }
    }

    return {
      driveConnected: hasToken || Boolean(preExtractedByDriveFileId),
      totalFilesScanned: fileReports.length,
      totalQuestionsEvaluated: fileReports.reduce((acc, f) => acc + f.questionCount, 0),
      totals,
      files: fileReports,
    };
  }

  /**
   * Applies ONLY explicitly confirmed official keys inside a single transaction.
   * - Never overwrites `status === 'published'` unless `allowOverwritePublished === true`.
   * - Refuses to write >= 2 official letters to a `QCS` unless `retypeToQcm === true`.
   * - Never auto-publishes (keeps `in_review` items ready for manual bulk publish).
   */
  async applyOfficialKeyRecovery(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    appliedCount: number;
    retypedToQcmCount: number;
    skippedPublishedCount: number;
    blockedQcsMultiKeyCount: number;
    skippedMissingOptionsCount: number;
    details: Array<{
      questionId: string;
      action: 'applied' | 'skipped_published' | 'blocked_qcs_multi_key' | 'skipped_missing_options' | 'not_found';
      provenanceTag: string | null;
      retypedToQcm: boolean;
    }>;
  }> {
    const parsed = applyOfficialKeyRecoverySchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OfficialKeyRecoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid key recovery apply payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { allowOverwritePublished, items } = parsed.data;
    const nowIso = new Date().toISOString();

    let appliedCount = 0;
    let retypedToQcmCount = 0;
    let skippedPublishedCount = 0;
    let blockedQcsMultiKeyCount = 0;
    let skippedMissingOptionsCount = 0;
    const details: Array<{
      questionId: string;
      action: 'applied' | 'skipped_published' | 'blocked_qcs_multi_key' | 'skipped_missing_options' | 'not_found';
      provenanceTag: string | null;
      retypedToQcm: boolean;
    }> = [];

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const ids = items.map((i) => i.questionId);
      const qRows = await tx
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          sourceQuestionRef: questions.sourceQuestionRef,
          explanation: questions.explanation,
          version: questions.version,
        })
        .from(questions)
        .where(inArray(questions.id, ids))
        .all();
      const qById = new Map(qRows.map((q) => [q.id, q]));

      const optRows = await tx
        .select({
          id: questionOptions.id,
          questionId: questionOptions.questionId,
          label: questionOptions.label,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, ids))
        .all();
      const optsByQ = new Map<string, Array<{ id: string; label: string }>>();
      for (const o of optRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ id: o.id, label: o.label });
        optsByQ.set(o.questionId, list);
      }

      for (const item of items) {
        const q = qById.get(item.questionId);
        if (!q || (q.questionType !== 'QCM' && q.questionType !== 'QCS')) {
          details.push({
            questionId: item.questionId,
            action: 'not_found',
            provenanceTag: null,
            retypedToQcm: false,
          });
          continue;
        }

        if (q.status === 'published' && !allowOverwritePublished) {
          skippedPublishedCount += 1;
          details.push({
            questionId: q.id,
            action: 'skipped_published',
            provenanceTag: null,
            retypedToQcm: false,
          });
          continue;
        }

        const letters: AnswerLetter[] = normalizeLettersArray(item.letters);
        if (letters.length === 0) continue;

        // Extra Safety Check: refuse forcing >= 2 official letters onto a QCS
        const needsRetype = q.questionType === 'QCS' && letters.length >= 2;
        if (needsRetype && !item.retypeToQcm) {
          blockedQcsMultiKeyCount += 1;
          details.push({
            questionId: q.id,
            action: 'blocked_qcs_multi_key',
            provenanceTag: null,
            retypedToQcm: false,
          });
          continue;
        }

        const qOpts = optsByQ.get(q.id) ?? [];
        const availableLabels = new Set(qOpts.map((o) => o.label));
        const allLettersExist = letters.every((l) => availableLabels.has(l));
        if (qOpts.length < 2 || !allLettersExist) {
          skippedMissingOptionsCount += 1;
          details.push({
            questionId: q.id,
            action: 'skipped_missing_options',
            provenanceTag: null,
            retypedToQcm: false,
          });
          continue;
        }

        const letterSet = new Set<string>(letters);
        for (const opt of qOpts) {
          await tx
            .update(questionOptions)
            .set({ isCorrect: letterSet.has(opt.label) })
            .where(eq(questionOptions.id, opt.id))
            .run();
        }

        const inferredSlug =
          item.gridSectionSlug ??
          (item.gridPageNumber ? normalizeSectionSlug(extractQuestionBlockKey(q.sourceQuestionRef)) : null);

        const provenanceTag = formatOfficialKeyProvenanceTag({
          category: item.category as KeyRecoveryCategory,
          gridPageNumber: item.gridPageNumber,
          gridSectionSlug: inferredSlug,
          rgbHex: item.rgbHex,
          rgbPageNumber: item.rgbPageNumber,
        });

        const nextExplanation = buildExplanationAfterOfficialKeyRecovery({
          currentExplanation: q.explanation,
          category: item.category as KeyRecoveryCategory,
          gridPageNumber: item.gridPageNumber,
          gridSectionSlug: inferredSlug,
          rgbHex: item.rgbHex,
          rgbPageNumber: item.rgbPageNumber,
        });

        await tx
          .update(questions)
          .set({
            ...(needsRetype && item.retypeToQcm ? { questionType: 'QCM' as const } : {}),
            hasOfficialCorrige: true,
            explanation: nextExplanation,
            version: (q.version ?? 1) + 1,
            updatedAt: nowIso,
          })
          .where(eq(questions.id, q.id))
          .run();

        appliedCount += 1;
        if (needsRetype && item.retypeToQcm) retypedToQcmCount += 1;
        details.push({
          questionId: q.id,
          action: 'applied',
          provenanceTag,
          retypedToQcm: Boolean(needsRetype && item.retypeToQcm),
        });
      }

      if (appliedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_14_recover_official_keys',
            targetType: 'question_bank',
            targetId: 'official_key_recovery',
            metadataJson: JSON.stringify({
              appliedCount,
              retypedToQcmCount,
              skippedPublishedCount,
              blockedQcsMultiKeyCount,
              skippedMissingOptionsCount,
              allowOverwritePublished,
              questionIds: details
                .filter((d) => d.action === 'applied')
                .map((d) => d.questionId)
                .slice(0, 120),
            }),
          })
          .run();
      }
    });

    return {
      appliedCount,
      retypedToQcmCount,
      skippedPublishedCount,
      blockedQcsMultiKeyCount,
      skippedMissingOptionsCount,
      details,
    };
  }

  /**
   * Phase 9.16 idempotent cleanup: replaces the exact stale unextracted placeholder
   * ("Corrigé non détecté automatiquement lors de l’extraction — vérifier les bonnes
   * propositions avant publication.") ONLY on `in_review` QCM/QCS rows that already
   * carry an official key (`hasOfficialCorrige = true` or `[pdf_(rgb|grid|consensus):...]`).
   * Never touches real authored explanations, never modifies published rows, never deletes.
   */
  async cleanupStalePlaceholderExplanationsOnKeyedInReview(
    actorUserId: string | null
  ): Promise<{ scannedCount: number; updatedCount: number }> {
    const candidates = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        hasOfficialCorrige: questions.hasOfficialCorrige,
        explanation: questions.explanation,
      })
      .from(questions)
      .where(eq(questions.status, 'in_review'))
      .all();

    const targets = candidates.filter((q) => {
      if (q.questionType !== 'QCM' && q.questionType !== 'QCS') return false;
      const exp = q.explanation ?? '';
      const hasProvenanceTag = /\[pdf_(?:consensus|rgb|grid|recovered_key)[^\]]*\]/i.test(exp);
      if (!q.hasOfficialCorrige && !hasProvenanceTag) return false;
      return isStaleUnextractedExplanationPlaceholder(exp);
    });

    if (targets.length === 0) {
      return { scannedCount: candidates.length, updatedCount: 0 };
    }

    const nowIso = new Date().toISOString();
    let updatedCount = 0;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      for (const q of targets) {
        const exp = q.explanation ?? '';
        const tagMatch = exp.match(/\[pdf_(?:consensus|rgb|grid|recovered_key)[^\]]*\]/i);
        const tag = tagMatch?.[0] ?? null;

        let sourceDesc = 'PDF officiel';
        if (tag) {
          if (tag.startsWith('[pdf_consensus:')) {
            const m = tag.match(/grid_p(\d+)\+rgb_(#[0-9A-F]{6})_p(\d+)/i);
            sourceDesc = m
              ? `consensus grille p.${m[1]} + couleur ${m[2]} p.${m[3]}`
              : 'consensus grille + couleur PDF';
          } else if (tag.startsWith('[pdf_rgb:')) {
            const m = tag.match(/rgb:(#[0-9A-F]{6}):p(\d+)/i);
            sourceDesc = m ? `couleur ${m[1]} p.${m[2]}` : 'couleur PDF';
          } else if (tag.startsWith('[pdf_grid:')) {
            const m = tag.match(/grid:p(\d+)/i);
            sourceDesc = m ? `grille p.${m[1]}` : 'grille PDF';
          }
        }

        const nextExplanation = tag
          ? `Corrigé officiel vérifié automatiquement depuis le PDF (source : ${sourceDesc}). ${tag}`
          : `Corrigé officiel vérifié automatiquement depuis le PDF (source : ${sourceDesc}).`;

        await tx
          .update(questions)
          .set({
            explanation: nextExplanation,
            updatedAt: nowIso,
          })
          .where(eq(questions.id, q.id))
          .run();
        updatedCount += 1;
      }

      if (updatedCount > 0 && actorUserId) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_16_cleanup_stale_placeholders',
            targetType: 'question_bank',
            targetId: 'in_review_keyed',
            metadataJson: JSON.stringify({ updatedCount }),
          })
          .run();
      }
    });

    return { scannedCount: candidates.length, updatedCount };
  }

  /**
   * Phase 9.17 read-only audit of all `in_review` QCM/QCS rows currently counted as
   * verified (`isQuestionAnswerKeyVerified` logic), reporting exact IDs, provenance tags,
   * source PDFs, and flagging any unscoped `[pdf_grid:pN]` keys on multi-block sources
   * so admins can inspect the "+N pre-verified" rows directly and clear only stale ones.
   */
  async auditPreVerifiedInReviewKeys(): Promise<{
    totalPreVerifiedCount: number;
    suspiciousUnscopedCount: number;
    byProvenance: {
      pdfConsensus: number;
      pdfRgb: number;
      pdfGrid: number;
      otherPreExisting: number;
    };
    items: Array<{
      questionId: string;
      questionType: 'QCM' | 'QCS';
      sourceLabel: string;
      sourceQuestionRef: string | null;
      sourcePageNumber: number | null;
      correctLabels: string[];
      provenanceKind: 'pdf_consensus' | 'pdf_rgb' | 'pdf_grid' | 'other_preexisting';
      provenanceTag: string | null;
      provenanceReason: string;
      unscopedReason: 'unscoped_legacy_grid' | 'mismatched_section_grid' | null;
      isSuspiciousUnscopedGrid: boolean;
      explanationSnippet: string;
    }>;
  }> {
    const allMcqRefs = await this.db
      .select({
        questionType: questions.questionType,
        sourceQuestionRef: questions.sourceQuestionRef,
      })
      .from(questions)
      .all();
    const blocksBySource = new Map<string, Set<string>>();
    for (const rr of allMcqRefs) {
      if (rr.questionType !== 'QCM' && rr.questionType !== 'QCS') continue;
      const ref = rr.sourceQuestionRef ?? '';
      const src = ref.split('#')[0]?.trim() || 'Sans référence';
      const set = blocksBySource.get(src) ?? new Set<string>();
      set.add(extractQuestionBlockKey(ref));
      blocksBySource.set(src, set);
    }

    const rows = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        hasOfficialCorrige: questions.hasOfficialCorrige,
        sourcePageNumber: questions.sourcePageNumber,
        sourceQuestionRef: questions.sourceQuestionRef,
        explanation: questions.explanation,
      })
      .from(questions)
      .where(eq(questions.status, 'in_review'))
      .all();

    const mcqs = rows.filter((r) => r.questionType === 'QCM' || r.questionType === 'QCS');
    const qIds = mcqs.map((r) => r.id);
    const optsByQ = new Map<string, Array<{ label: string; isCorrect: boolean }>>();
    for (let i = 0; i < qIds.length; i += 180) {
      const chunk = qIds.slice(i, i + 180);
      const optRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          label: questionOptions.label,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const o of optRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ label: o.label, isCorrect: Boolean(o.isCorrect) });
        optsByQ.set(o.questionId, list);
      }
    }

    const byProvenance = {
      pdfConsensus: 0,
      pdfRgb: 0,
      pdfGrid: 0,
      otherPreExisting: 0,
    };

    const items: Array<{
      questionId: string;
      questionType: 'QCM' | 'QCS';
      sourceLabel: string;
      sourceQuestionRef: string | null;
      sourcePageNumber: number | null;
      correctLabels: string[];
      provenanceKind: 'pdf_consensus' | 'pdf_rgb' | 'pdf_grid' | 'other_preexisting';
      provenanceTag: string | null;
      provenanceReason: string;
      unscopedReason: 'unscoped_legacy_grid' | 'mismatched_section_grid' | null;
      isSuspiciousUnscopedGrid: boolean;
      explanationSnippet: string;
    }> = [];
    let suspiciousUnscopedCount = 0;

    for (const r of mcqs) {
      const exp = (r.explanation ?? '').trim();
      const opts = optsByQ.get(r.id) ?? [];
      const correctLabels = opts.filter((o) => o.isCorrect).map((o) => o.label);
      if (correctLabels.length === 0) continue;
      if (/\[answer_key_needs_verification\]/i.test(exp)) continue;

      const src = (r.sourceQuestionRef ?? '').split('#')[0]?.trim() || 'Sans référence';
      const isMultiBlock = (blocksBySource.get(src)?.size ?? 0) >= 2;
      const tagMatch = exp.match(/\[pdf_(?:consensus|rgb|grid|recovered_key)[^\]]*\]/i);
      const provenanceTag = tagMatch?.[0] ?? null;

      let provenanceKind: 'pdf_consensus' | 'pdf_rgb' | 'pdf_grid' | 'other_preexisting' =
        'other_preexisting';
      let provenanceReason =
        'Clé préexistante sans balise [pdf_*] (import initial ou validation manuelle antérieure).';

      if (provenanceTag?.startsWith('[pdf_consensus:')) {
        provenanceKind = 'pdf_consensus';
        byProvenance.pdfConsensus += 1;
        provenanceReason = 'Consensus confirmé (Grille + Couleur PDF).';
      } else if (provenanceTag?.startsWith('[pdf_rgb:')) {
        provenanceKind = 'pdf_rgb';
        byProvenance.pdfRgb += 1;
        provenanceReason = 'Extrait directement depuis la couleur/surlignage des options dans le PDF.';
      } else if (provenanceTag?.startsWith('[pdf_grid:')) {
        provenanceKind = 'pdf_grid';
        byProvenance.pdfGrid += 1;
        provenanceReason = 'Extrait depuis une grille de réponses en fin de PDF.';
      } else {
        byProvenance.otherPreExisting += 1;
        if (exp.length > 0) {
          provenanceReason = `Clé préexistante sans balise [pdf_*] — explication : « ${exp.slice(0, 90)} »`;
        }
      }

      const unscopedCheck = isUnscopedOrMismatchedGridExplanation({
        explanation: exp,
        sourceQuestionRef: r.sourceQuestionRef,
        isMultiBlockSource: isMultiBlock,
      });
      const isSuspiciousUnscopedGrid = unscopedCheck.isFlagged;
      if (isSuspiciousUnscopedGrid) {
        suspiciousUnscopedCount += 1;
        provenanceReason =
          unscopedCheck.reason === 'mismatched_section_grid'
            ? `Section incohérente : balise « ${unscopedCheck.taggedSlug} » ≠ question « ${unscopedCheck.questionSlug} ».`
            : 'Ancienne balise grille sans section [pdf_grid:pXX] sur un PDF multi-chapitres.';
      }

      items.push({
        questionId: r.id,
        questionType: r.questionType as 'QCM' | 'QCS',
        sourceLabel: src,
        sourceQuestionRef: r.sourceQuestionRef,
        sourcePageNumber: r.sourcePageNumber,
        correctLabels,
        provenanceKind,
        provenanceTag,
        provenanceReason,
        unscopedReason: unscopedCheck.reason,
        isSuspiciousUnscopedGrid,
        explanationSnippet: exp.slice(0, 140),
      });
    }

    return {
      totalPreVerifiedCount: items.length,
      suspiciousUnscopedCount,
      byProvenance,
      items,
    };
  }

  /**
   * Phase 9.17 safe stale-key reset: ONLY touches explicitly confirmed `in_review`
   * QCM/QCS rows (NEVER published, NEVER deletes). Clears `isCorrect` flags and
   * `hasOfficialCorrige`, marks `[answer_key_needs_verification]`, and writes an audit log.
   */
  async clearStaleUnscopedInReviewKeys(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    clearedCount: number;
    skippedPublishedCount: number;
    notFoundCount: number;
    clearedIds: string[];
  }> {
    const schema = z.object({
      questionIds: z.array(z.string().trim().min(1)).min(1).max(300),
      reason: z.string().trim().max(240).optional(),
    });
    const parsed = schema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OfficialKeyRecoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid stale-key reset payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const uniqueIds = Array.from(new Set(parsed.data.questionIds));
    const nowIso = new Date().toISOString();
    let clearedCount = 0;
    let skippedPublishedCount = 0;
    let notFoundCount = 0;
    const clearedIds: string[] = [];

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const qRows = await tx
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          explanation: questions.explanation,
          version: questions.version,
        })
        .from(questions)
        .where(inArray(questions.id, uniqueIds))
        .all();
      const qById = new Map(qRows.map((q) => [q.id, q]));

      for (const id of uniqueIds) {
        const q = qById.get(id);
        if (!q || (q.questionType !== 'QCM' && q.questionType !== 'QCS')) {
          notFoundCount += 1;
          continue;
        }
        if (q.status !== 'in_review') {
          if (q.status === 'published') skippedPublishedCount += 1;
          continue;
        }

        await tx
          .update(questionOptions)
          .set({ isCorrect: false })
          .where(eq(questionOptions.questionId, q.id))
          .run();

        const cleanedExp = (q.explanation ?? '')
          .replace(/\[pdf_(?:consensus|rgb|grid|recovered_key)[^\]]*\]\s*/gi, '')
          .trim();
        const nextExplanation = cleanedExp.includes('[answer_key_needs_verification]')
          ? cleanedExp
          : cleanedExp
            ? `${cleanedExp} [answer_key_needs_verification]`
            : 'Corrigé retiré automatiquement (clé de grille non rattachée à un sous-examen unique) — vérifier avant publication. [answer_key_needs_verification]';

        await tx
          .update(questions)
          .set({
            hasOfficialCorrige: false,
            explanation: nextExplanation,
            version: (q.version ?? 1) + 1,
            updatedAt: nowIso,
          })
          .where(eq(questions.id, q.id))
          .run();

        clearedCount += 1;
        clearedIds.push(q.id);
      }

      if (clearedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_17_clear_stale_unscoped_keys',
            targetType: 'question_bank',
            targetId: 'in_review_stale_keys',
            metadataJson: JSON.stringify({
              clearedCount,
              skippedPublishedCount,
              reason: parsed.data.reason ?? 'manual_or_autopilot_stale_scope_cleanup',
              questionIds: clearedIds.slice(0, 120),
            }),
          })
          .run();
      }
    });

    return {
      clearedCount,
      skippedPublishedCount,
      notFoundCount,
      clearedIds,
    };
  }

  private static readonly GRID_BLOCK_MAPPINGS_SETTING_KEY = 'phase9_18_grid_block_mappings';

  private async loadGridBlockMappings(): Promise<
    Record<
      string,
      { sectionSlug: string | null; status: 'bound' | 'ignored'; updatedAt: string; updatedBy: string | null }
    >
  > {
    const row = await this.db
      .select({ valueJson: settings.valueJson })
      .from(settings)
      .where(eq(settings.key, OfficialKeyRecoveryService.GRID_BLOCK_MAPPINGS_SETTING_KEY))
      .get();
    if (!row?.valueJson) return {};
    try {
      const parsed = JSON.parse(row.valueJson);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private async saveGridBlockMapping(
    tx: AppDatabase,
    actorUserId: string,
    driveFileId: string,
    blockId: string,
    entry: { sectionSlug: string | null; status: 'bound' | 'ignored' }
  ): Promise<void> {
    const existingRow = await tx
      .select({ valueJson: settings.valueJson })
      .from(settings)
      .where(eq(settings.key, OfficialKeyRecoveryService.GRID_BLOCK_MAPPINGS_SETTING_KEY))
      .get();
    let current: Record<string, unknown> = {};
    if (existingRow?.valueJson) {
      try {
        const parsed = JSON.parse(existingRow.valueJson);
        if (parsed && typeof parsed === 'object') current = parsed;
      } catch {
        current = {};
      }
    }
    const nowIso = new Date().toISOString();
    current[`${driveFileId}::${blockId}`] = {
      sectionSlug: entry.sectionSlug,
      status: entry.status,
      updatedAt: nowIso,
      updatedBy: actorUserId,
    };
    const nextJson = JSON.stringify(current);
    if (existingRow) {
      await tx
        .update(settings)
        .set({ valueJson: nextJson, updatedBy: actorUserId, updatedAt: nowIso })
        .where(eq(settings.key, OfficialKeyRecoveryService.GRID_BLOCK_MAPPINGS_SETTING_KEY))
        .run();
    } else {
      await tx
        .insert(settings)
        .values({
          key: OfficialKeyRecoveryService.GRID_BLOCK_MAPPINGS_SETTING_KEY,
          valueJson: nextJson,
          updatedBy: actorUserId,
          updatedAt: nowIso,
        })
        .run();
    }
  }

  /**
   * Phase 9.18 Interactive 1-Click Grid Block Mapper:
   * Persists `{ driveFileId::blockId -> sectionSlug }` and applies grid entries strictly
   * to `in_review` QCM/QCS questions inside that exact section slug.
   * Obeys anti-all-A guard, QCS >= 2 block, option existence, and ZERO overwrite of published keys.
   */
  async bindGridBlockAndApply(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    sectionSlug: string;
    appliedCount: number;
    blockedQcsMultiKeyCount: number;
    skippedPublishedCount: number;
    skippedMissingOptionsCount: number;
    unmatchedEntriesCount: number;
  }> {
    const schema = z.object({
      driveFileId: z.string().trim().min(1),
      blockId: z.string().trim().min(1),
      pageNumber: z.number().int().positive(),
      sectionSlug: z.string().trim().min(1).max(80),
      entries: z
        .array(
          z.object({
            questionNumber: z.string().trim().min(1),
            letters: z.array(z.enum(['A', 'B', 'C', 'D', 'E'])).min(1).max(5),
          })
        )
        .min(1)
        .max(200),
    });
    const parsed = schema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OfficialKeyRecoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid grid block binding payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { driveFileId, blockId, pageNumber, entries } = parsed.data;
    const sectionSlug = normalizeSectionSlug(parsed.data.sectionSlug);
    if (!sectionSlug) {
      throw new OfficialKeyRecoveryError('Invalid section slug', 400, 'INVALID_SECTION_SLUG');
    }

    // Anti-all-A guard: refuse binding uniform >= 85% single-letter blocks (>= 4 entries)
    if (entries.length >= 4) {
      const counts = new Map<string, number>();
      for (const e of entries) {
        const sig = normalizeLettersArray(e.letters).join(',');
        counts.set(sig, (counts.get(sig) ?? 0) + 1);
      }
      let bestSig = '';
      let bestCnt = 0;
      for (const [sig, cnt] of counts.entries()) {
        if (cnt > bestCnt) {
          bestCnt = cnt;
          bestSig = sig;
        }
      }
      if (bestSig.length === 1 && bestCnt / entries.length >= 0.85) {
        throw new OfficialKeyRecoveryError(
          `Bloc rejeté (garde anti-tout-${bestSig}) : ${Math.round((bestCnt / entries.length) * 100)}% des entrées valent ${bestSig}.`,
          400,
          'ANTI_ALL_A_GUARD'
        );
      }
    }

    const nowIso = new Date().toISOString();
    let appliedCount = 0;
    let blockedQcsMultiKeyCount = 0;
    let skippedPublishedCount = 0;
    let skippedMissingOptionsCount = 0;
    let unmatchedEntriesCount = 0;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await this.saveGridBlockMapping(tx as unknown as AppDatabase, actorUserId, driveFileId, blockId, {
        sectionSlug,
        status: 'bound',
      });

      const allQs = await tx
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          sourceDriveFileId: questions.sourceDriveFileId,
          sourceQuestionRef: questions.sourceQuestionRef,
          explanation: questions.explanation,
          version: questions.version,
        })
        .from(questions)
        .where(eq(questions.sourceDriveFileId, driveFileId))
        .all();

      const sectionQs = allQs.filter(
        (q) =>
          (q.questionType === 'QCM' || q.questionType === 'QCS') &&
          normalizeSectionSlug(extractQuestionBlockKey(q.sourceQuestionRef)) === sectionSlug
      );

      const qByNum = new Map<string, typeof sectionQs>();
      for (const q of sectionQs) {
        const qNum = extractQuestionNumberFromRef(q.sourceQuestionRef);
        if (!qNum) continue;
        const list = qByNum.get(qNum) ?? [];
        list.push(q);
        qByNum.set(qNum, list);
      }

      const sectionQIds = sectionQs.map((q) => q.id);
      const optsByQ = new Map<string, Array<{ id: string; label: string }>>();
      for (let i = 0; i < sectionQIds.length; i += 180) {
        const chunk = sectionQIds.slice(i, i + 180);
        const optRows = await tx
          .select({
            id: questionOptions.id,
            questionId: questionOptions.questionId,
            label: questionOptions.label,
          })
          .from(questionOptions)
          .where(inArray(questionOptions.questionId, chunk))
          .all();
        for (const o of optRows) {
          const list = optsByQ.get(o.questionId) ?? [];
          list.push({ id: o.id, label: o.label });
          optsByQ.set(o.questionId, list);
        }
      }

      for (const entry of entries) {
        const qNum = String(parseInt(entry.questionNumber, 10));
        const letters = normalizeLettersArray(entry.letters);
        if (letters.length === 0) continue;
        const targets = qByNum.get(qNum) ?? [];
        if (targets.length === 0) {
          unmatchedEntriesCount += 1;
          continue;
        }
        for (const q of targets) {
          if (q.status === 'published') {
            skippedPublishedCount += 1;
            continue;
          }
          if (q.status !== 'in_review') continue;
          if (q.questionType === 'QCS' && letters.length >= 2) {
            blockedQcsMultiKeyCount += 1;
            continue;
          }
          const qOpts = optsByQ.get(q.id) ?? [];
          const avail = new Set(qOpts.map((o) => o.label));
          if (qOpts.length < 2 || !letters.every((l) => avail.has(l))) {
            skippedMissingOptionsCount += 1;
            continue;
          }
          const letterSet = new Set<string>(letters);
          for (const opt of qOpts) {
            await tx
              .update(questionOptions)
              .set({ isCorrect: letterSet.has(opt.label) })
              .where(eq(questionOptions.id, opt.id))
              .run();
          }
          const nextExplanation = buildExplanationAfterOfficialKeyRecovery({
            currentExplanation: q.explanation,
            category: 'grid_only_high',
            gridPageNumber: pageNumber,
            gridSectionSlug: sectionSlug,
          });
          await tx
            .update(questions)
            .set({
              hasOfficialCorrige: true,
              explanation: nextExplanation,
              version: (q.version ?? 1) + 1,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, q.id))
            .run();
          appliedCount += 1;
        }
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question_bank.phase9_18_bind_grid_block',
          targetType: 'drive_grid_block',
          targetId: `${driveFileId}::${blockId}`,
          metadataJson: JSON.stringify({
            pageNumber,
            sectionSlug,
            appliedCount,
            blockedQcsMultiKeyCount,
            skippedPublishedCount,
            skippedMissingOptionsCount,
            unmatchedEntriesCount,
          }),
        })
        .run();
    });

    return {
      sectionSlug,
      appliedCount,
      blockedQcsMultiKeyCount,
      skippedPublishedCount,
      skippedMissingOptionsCount,
      unmatchedEntriesCount,
    };
  }

  /**
   * Phase 9.18: Persists an explicit admin decision to ignore a grid block so it never
   * auto-matches or reappears in the 1-Click Grid Block Mapper.
   */
  async ignoreGridBlock(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{ ignored: true; driveFileId: string; blockId: string }> {
    const schema = z.object({
      driveFileId: z.string().trim().min(1),
      blockId: z.string().trim().min(1),
      pageNumber: z.number().int().positive().optional(),
    });
    const parsed = schema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new OfficialKeyRecoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid ignore grid block payload',
        400,
        'VALIDATION_ERROR'
      );
    }
    const { driveFileId, blockId, pageNumber } = parsed.data;
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await this.saveGridBlockMapping(tx as unknown as AppDatabase, actorUserId, driveFileId, blockId, {
        sectionSlug: null,
        status: 'ignored',
      });
      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question_bank.phase9_18_ignore_grid_block',
          targetType: 'drive_grid_block',
          targetId: `${driveFileId}::${blockId}`,
          metadataJson: JSON.stringify({ pageNumber: pageNumber ?? null }),
        })
        .run();
    });
    return { ignored: true, driveFileId, blockId };
  }
}

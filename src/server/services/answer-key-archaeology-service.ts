import { inArray, eq } from 'drizzle-orm';
import { z } from 'zod';
import { resolveDb, type AppDatabase, type DatabaseOrConnection } from '../db/client';
import { documents, driveDiscoveryItems, modules, questions } from '../db/schema';
import {
  classifyPdfAnswerKeyArchaeology,
  computeFilenameSimilarity,
  type AnswerKeyArchaeologyClassification,
} from '../../lib/sourcePageIntegrityHelpers';
import { extractDriveFileIdFromStorageKey } from './source-page-service';
import { MAX_INSPECTED_FILE_BYTES } from './drive-document-parser';

export class AnswerKeyArchaeologyError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'ARCHAEOLOGY_ERROR'
  ) {
    super(message);
  }
}

export const scanAnswerKeysSchema = z.object({
  googleAccessToken: z.string().trim().optional(),
  sourceFilter: z.string().trim().max(200).optional(),
  maxFiles: z.coerce.number().int().min(1).max(30).optional().default(12),
});

export interface AnswerKeyArchaeologyFileResult {
  sourceLabel: string;
  driveFileId: string | null;
  driveFileName: string | null;
  moduleCode: string | null;
  inReviewQuestionCount: number;
  numPages: number;
  classification: AnswerKeyArchaeologyClassification | 'unresolved_drive_file' | 'download_error';
  keyTablePages: number[];
  sampleKeyPairs: string[];
  styledSignals: string[];
  wrongFileReason: string | null;
  error?: string;
}

export interface PdfDeepInspectionResult {
  numPages: number;
  pageTexts: string[];
  hasBoldStyledOptions: boolean;
  hasColoredOptionTokens: boolean;
  hasHighlightAnnotations: boolean;
  hasUnderlinedOrVectorTicks: boolean;
}

/**
 * Deterministic deep PDF inspection via `pdfjs-dist/legacy/build/pdf.mjs`:
 * extracts page text, font-name bold/italic cues, highlight annotations, and
 * RGB/CMYK non-black color switches / thin underline strokes inside operator lists.
 */
async function inspectPdfDeepFromBuffer(bytes: Uint8Array): Promise<PdfDeepInspectionResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({ data: bytes, verbosity: 0 });
  const doc = await loadingTask.promise;
  const OPS = (pdfjs as unknown as { OPS?: Record<string, number> }).OPS ?? {};

  try {
    const pageTexts: string[] = [];
    let hasBoldStyledOptions = false;
    let hasColoredOptionTokens = false;
    let hasHighlightAnnotations = false;
    let hasUnderlinedOrVectorTicks = false;

    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const styles = (tc.styles ?? {}) as Record<string, { fontFamily?: string }>;
      const items = tc.items as Array<{ str?: string; hasEOL?: boolean; fontName?: string }>;

      const fontUsageCounts = new Map<string, number>();
      let lineBuf = '';
      const pageLines: string[] = [];

      for (const it of items) {
        const s = it.str ?? '';
        const fn = it.fontName ?? '';
        if (fn && s.trim().length > 0) {
          fontUsageCounts.set(fn, (fontUsageCounts.get(fn) ?? 0) + s.trim().length);
        }
        lineBuf += s;
        if (it.hasEOL) {
          pageLines.push(lineBuf.trim());
          lineBuf = '';
        } else {
          lineBuf += ' ';
        }
      }
      if (lineBuf.trim()) pageLines.push(lineBuf.trim());
      pageTexts.push(pageLines.join('\n'));

      // Check bold font style on option lines (multiple font names or explicit bold family)
      if (!hasBoldStyledOptions && fontUsageCounts.size >= 2) {
        const boldFontNames = new Set<string>();
        for (const fn of fontUsageCounts.keys()) {
          const fam = styles[fn]?.fontFamily ?? '';
          if (/bold|black|heavy|semibold|demi|bd/i.test(`${fn} ${fam}`)) {
            boldFontNames.add(fn);
          }
        }
        if (boldFontNames.size > 0) {
          let curLine = '';
          let curHasBold = false;
          for (const it of items) {
            const s = it.str ?? '';
            if (it.fontName && boldFontNames.has(it.fontName) && s.trim().length >= 2) {
              curHasBold = true;
            }
            curLine += s;
            if (it.hasEOL) {
              if (curHasBold && /^[A-E]\s*[.)\-–—]\s+\S/.test(curLine.trim())) {
                hasBoldStyledOptions = true;
                break;
              }
              curLine = '';
              curHasBold = false;
            }
          }
        }
      }

      // Check highlight/markup/strikeout/underline annotations
      if (!hasHighlightAnnotations) {
        try {
          const annots = (await page.getAnnotations()) as Array<{ subtype?: string }>;
          if (
            annots.some((a) =>
              /^(Highlight|Underline|Squiggly|StrikeOut|Ink|FreeText)$/i.test(a.subtype ?? '')
            )
          ) {
            hasHighlightAnnotations = true;
          }
        } catch {
          // Ignore malformed annotation streams gracefully
        }
      }

      // Check non-black/non-gray fill/stroke RGB color switches & vector underlines
      if (!hasColoredOptionTokens || !hasUnderlinedOrVectorTicks) {
        try {
          const opList = await page.getOperatorList();
          const fnArray = opList.fnArray ?? [];
          const argsArray = opList.argsArray ?? [];
          const setFillRGB = OPS.setFillRGBColor;
          const setStrokeRGB = OPS.setStrokeRGBColor;
          const setFillCMYK = OPS.setFillCMYKColor;

          let nonGrayColorSwitches = 0;
          let thinStrokeRects = 0;
          for (let k = 0; k < fnArray.length; k += 1) {
            const fn = fnArray[k];
            const args = argsArray[k];
            if (
              (setFillRGB !== undefined && fn === setFillRGB) ||
              (setStrokeRGB !== undefined && fn === setStrokeRGB)
            ) {
              const colorArg = args?.[0];
              if (typeof colorArg === 'string' && colorArg.startsWith('#')) {
                const hex = colorArg.slice(1);
                if (hex.length === 6) {
                  const r = parseInt(hex.slice(0, 2), 16);
                  const g = parseInt(hex.slice(2, 4), 16);
                  const b = parseInt(hex.slice(4, 6), 16);
                  const spread = Math.max(r, g, b) - Math.min(r, g, b);
                  if (spread >= 45) nonGrayColorSwitches += 1;
                }
              } else if (Array.isArray(args) && args.length >= 3) {
                const r = Number(args[0]);
                const g = Number(args[1]);
                const b = Number(args[2]);
                const spread = Math.max(r, g, b) - Math.min(r, g, b);
                if (spread >= 0.2 || spread >= 45) nonGrayColorSwitches += 1;
              }
            } else if (setFillCMYK !== undefined && fn === setFillCMYK && Array.isArray(args) && args.length >= 4) {
              const c = Number(args[0]);
              const m = Number(args[1]);
              const y = Number(args[2]);
              if (Math.max(c, m, y) >= 0.25 && Math.max(c, m, y) - Math.min(c, m, y) >= 0.18) {
                nonGrayColorSwitches += 1;
              }
            } else if (OPS.rectangle !== undefined && fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
              const w = Math.abs(Number(args[2]));
              const h = Math.abs(Number(args[3]));
              if (w >= 18 && h > 0 && h <= 2.5) thinStrokeRects += 1;
            }
          }
          if (nonGrayColorSwitches >= 2) hasColoredOptionTokens = true;
          if (thinStrokeRects >= 3) hasUnderlinedOrVectorTicks = true;
        } catch {
          // Ignore operator list failures gracefully
        }
      }
    }

    return {
      numPages: doc.numPages,
      pageTexts,
      hasBoldStyledOptions,
      hasColoredOptionTokens,
      hasHighlightAnnotations,
      hasUnderlinedOrVectorTicks,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export class AnswerKeyArchaeologyService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.db = resolveDb(dbOrConn);
  }

  /**
   * Free deterministic archaeology across PDFs linked to `in_review` QCM/QCS questions
   * (prioritizing filenames containing `corrigé`, `correction`, `solution`, `grille`, `QCM`).
   * Zero Gemini calls, zero DB writes.
   */
  async scanAnswerKeys(rawInput: unknown): Promise<{
    driveConnected: boolean;
    totalSourcesScanned: number;
    countsByClassification: Record<string, number>;
    files: AnswerKeyArchaeologyFileResult[];
  }> {
    const parsed = scanAnswerKeysSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AnswerKeyArchaeologyError(
        parsed.error.issues[0]?.message ?? 'Invalid answer-key archaeology parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { googleAccessToken, sourceFilter, maxFiles } = parsed.data;
    const hasToken = Boolean(googleAccessToken && googleAccessToken.trim().length > 0);

    const rows = await this.db
      .select({
        id: questions.id,
        moduleCode: modules.code,
        sourceDocumentId: questions.sourceDocumentId,
        sourceDriveFileId: questions.sourceDriveFileId,
        sourceQuestionRef: questions.sourceQuestionRef,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(inArray(questions.questionType, ['QCM', 'QCS']))
      .all();

    const docIds = Array.from(
      new Set(rows.map((r) => r.sourceDocumentId).filter((id): id is string => Boolean(id)))
    );
    const docMap = new Map<string, { title: string; storageKey: string | null }>();
    if (docIds.length > 0) {
      const docs = await this.db
        .select({ id: documents.id, title: documents.title, storageKey: documents.storageKey })
        .from(documents)
        .where(inArray(documents.id, docIds))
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

    // Group in_review questions by source label before '#'
    const groups = new Map<
      string,
      {
        sourceLabel: string;
        driveFileId: string | null;
        moduleCode: string | null;
        count: number;
      }
    >();

    for (const r of rows) {
      const beforeHash = (r.sourceQuestionRef ?? '').split('#')[0]?.trim() || '';
      const doc = r.sourceDocumentId ? docMap.get(r.sourceDocumentId) : undefined;
      const sourceLabel = beforeHash || doc?.title || 'Sans référence';
      if (
        sourceFilter &&
        !sourceLabel.toLowerCase().includes(sourceFilter.toLowerCase())
      ) {
        continue;
      }

      let driveFileId =
        r.sourceDriveFileId ??
        extractDriveFileIdFromStorageKey(doc?.storageKey) ??
        null;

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

      const existing = groups.get(sourceLabel);
      if (existing) {
        existing.count += 1;
        if (!existing.driveFileId && driveFileId) existing.driveFileId = driveFileId;
      } else {
        groups.set(sourceLabel, {
          sourceLabel,
          driveFileId,
          moduleCode: r.moduleCode,
          count: 1,
        });
      }
    }

    // Prioritize "corrigé" / "correction" / "solution" / "QCM" files first
    const sortedGroups = Array.from(groups.values())
      .sort((a, b) => {
        const aCorr = /corrig|correction|solution|grille|qcm/i.test(a.sourceLabel) ? 0 : 1;
        const bCorr = /corrig|correction|solution|grille|qcm/i.test(b.sourceLabel) ? 0 : 1;
        if (aCorr !== bCorr) return aCorr - bCorr;
        return b.count - a.count;
      })
      .slice(0, maxFiles);

    const results: AnswerKeyArchaeologyFileResult[] = [];
    const countsByClassification: Record<string, number> = {};

    for (const g of sortedGroups) {
      const driveMeta = g.driveFileId ? driveById.get(g.driveFileId) : undefined;
      if (!g.driveFileId) {
        const cls = 'unresolved_drive_file';
        countsByClassification[cls] = (countsByClassification[cls] ?? 0) + 1;
        results.push({
          sourceLabel: g.sourceLabel,
          driveFileId: null,
          driveFileName: null,
          moduleCode: g.moduleCode,
          inReviewQuestionCount: g.count,
          numPages: 0,
          classification: cls,
          keyTablePages: [],
          sampleKeyPairs: [],
          styledSignals: [],
          wrongFileReason: null,
        });
        continue;
      }

      if (!hasToken || !googleAccessToken) {
        const cls = 'scanned_needs_vision';
        countsByClassification[cls] = (countsByClassification[cls] ?? 0) + 1;
        results.push({
          sourceLabel: g.sourceLabel,
          driveFileId: g.driveFileId,
          driveFileName: driveMeta?.name ?? null,
          moduleCode: g.moduleCode,
          inReviewQuestionCount: g.count,
          numPages: 0,
          classification: cls,
          keyTablePages: [],
          sampleKeyPairs: [],
          styledSignals: [],
          wrongFileReason: null,
          error: 'Connexion Google Drive requise pour inspecter le contenu du PDF.',
        });
        continue;
      }

      try {
        const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(g.driveFileId)}?alt=media`;
        const res = await this.fetchImpl(url, {
          headers: { Authorization: `Bearer ${googleAccessToken}` },
        });
        if (!res.ok) {
          if (res.status === 401) {
            throw new AnswerKeyArchaeologyError('Google Drive token expired', 401, 'DRIVE_TOKEN_EXPIRED');
          }
          throw new Error(`HTTP ${res.status}`);
        }
        const ab = await res.arrayBuffer();
        if (ab.byteLength > MAX_INSPECTED_FILE_BYTES) {
          throw new Error('Fichier PDF > 20 Mo');
        }
        const deep = await inspectPdfDeepFromBuffer(new Uint8Array(ab));
        const verdict = classifyPdfAnswerKeyArchaeology({
          sourceLabel: g.sourceLabel,
          fileName: driveMeta?.name ?? g.sourceLabel,
          moduleCode: g.moduleCode,
          pageTexts: deep.pageTexts,
          hasBoldStyledOptions: deep.hasBoldStyledOptions,
          hasColoredOptionTokens: deep.hasColoredOptionTokens,
          hasHighlightAnnotations: deep.hasHighlightAnnotations,
          hasUnderlinedOrVectorTicks: deep.hasUnderlinedOrVectorTicks,
        });
        countsByClassification[verdict.classification] =
          (countsByClassification[verdict.classification] ?? 0) + 1;
        results.push({
          sourceLabel: g.sourceLabel,
          driveFileId: g.driveFileId,
          driveFileName: driveMeta?.name ?? null,
          moduleCode: g.moduleCode,
          inReviewQuestionCount: g.count,
          numPages: deep.numPages,
          classification: verdict.classification,
          keyTablePages: verdict.keyTable.pageNumbers,
          sampleKeyPairs: verdict.keyTable.samplePairs,
          styledSignals: verdict.styledSignals,
          wrongFileReason: verdict.wrongFileReason,
        });
      } catch (err) {
        if (err instanceof AnswerKeyArchaeologyError && err.code === 'DRIVE_TOKEN_EXPIRED') {
          throw err;
        }
        const cls = 'download_error';
        countsByClassification[cls] = (countsByClassification[cls] ?? 0) + 1;
        results.push({
          sourceLabel: g.sourceLabel,
          driveFileId: g.driveFileId,
          driveFileName: driveMeta?.name ?? null,
          moduleCode: g.moduleCode,
          inReviewQuestionCount: g.count,
          numPages: 0,
          classification: cls,
          keyTablePages: [],
          sampleKeyPairs: [],
          styledSignals: [],
          wrongFileReason: null,
          error: err instanceof Error ? err.message : 'Erreur lecture PDF',
        });
      }
    }

    return {
      driveConnected: hasToken,
      totalSourcesScanned: results.length,
      countsByClassification,
      files: results,
    };
  }
}

import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import {
  shouldAllowAutoAttachPageMatch,
  type AutoAttachConfidenceResult,
} from './sourcePageIntegrityHelpers';

let workerConfigured = false;

function ensurePdfWorkerConfigured() {
  if (workerConfigured) return;
  workerConfigured = true;
  if (typeof window !== 'undefined') {
    GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
  }
}

export interface RenderedPageResult {
  imageDataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg';
  width: number;
  height: number;
  pageNumber: number;
  numPages: number;
}

const MAX_RENDER_WIDTH = 1100;
const WEBP_QUALITY = 0.72;
const JPEG_FALLBACK_QUALITY = 0.78;

function normalizeForMatch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SEARCH_STOP_WORDS = new Set([
  'dans',
  'pour',
  'avec',
  'sans',
  'sous',
  'sur',
  'par',
  'est',
  'sont',
  'les',
  'des',
  'une',
  'aux',
  'ces',
  'cet',
  'cette',
  'qui',
  'que',
  'quoi',
  'quel',
  'quelle',
  'quels',
  'quelles',
  'donner',
  'donnez',
  'nommer',
  'nommez',
  'calculer',
  'calculez',
  'expliquer',
  'expliquez',
  'indiquer',
  'indiquez',
  'completer',
  'completez',
  'definir',
  'definissez',
  'question',
  'exercice',
  'qroc',
  'qcm',
  'qcs',
  'reponse',
  'corrige',
  'page',
]);

/**
 * Pure keyword extractor used to score PDF pages against a question's stem & source ref.
 */
export function extractPageMatchKeywords(
  stem: string,
  sourceQuestionRef?: string | null
): { exerciseTag: string | null; keywords: string[] } {
  const combined = `${sourceQuestionRef ?? ''} ${stem ?? ''}`;
  const exMatch =
    combined.match(/\b(?:exercice|probl[eè]me)\s*(?:n\s*[°o]\s*)?(\d{1,3})\b/i) ??
    (sourceQuestionRef ?? '').match(/#QROC-ex(\d+)/i);
  const exerciseTag = exMatch?.[1] ? `exercice ${exMatch[1]}` : null;

  const tokens = normalizeForMatch(stem)
    .split(' ')
    .filter((tok) => tok.length >= 4 && !SEARCH_STOP_WORDS.has(tok));

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const t of tokens) {
    if (!seen.has(t)) {
      seen.add(t);
      unique.push(t);
    }
    if (unique.length >= 16) break;
  }

  return { exerciseTag, keywords: unique };
}


/**
 * Scores page text strings against stem keywords and exercise number.
 * Returns 1-indexed best matching page (defaults to page 1 when text is sparse/image-only).
 */
export function pickBestMatchingPageNumber(
  pageTexts: ReadonlyArray<string>,
  stem: string,
  sourceQuestionRef?: string | null,
  preferredPage?: number | null
): number {
  if (pageTexts.length === 0) return 1;
  if (pageTexts.length === 1) return 1;

  const { exerciseTag, keywords } = extractPageMatchKeywords(stem, sourceQuestionRef);
  let bestPage =
    preferredPage && preferredPage >= 1 && preferredPage <= pageTexts.length ? preferredPage : 1;
  let bestScore = 0;

  for (let i = 0; i < pageTexts.length; i += 1) {
    const normPage = normalizeForMatch(pageTexts[i] ?? '');
    if (normPage.length < 10) continue;

    let score = 0;
    if (exerciseTag) {
      const exNum = exerciseTag.split(' ')[1];
      if (new RegExp(`\\b(?:exercice|exo|probleme)\\s*(?:n\\s*o?\\s*)?${exNum}\\b`).test(normPage)) {
        score += 12;
      }
    }
    for (const kw of keywords) {
      if (normPage.includes(kw)) {
        score += kw.length >= 7 ? 3 : 2;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestPage = i + 1;
    }
  }

  return bestPage;
}

/**
 * Phase 9.13 Hard Auto-Attach Verifier: refuses to attach any PDF page that fails
 * minimum token-overlap or triggers cross-module contamination (e.g. Biochimie -> Génétique).
 */
export function pickVerifiedMatchingPageNumber(input: {
  pageTexts: ReadonlyArray<string>;
  stem: string;
  options?: ReadonlyArray<{ optionText?: string } | string>;
  moduleCode?: string | null;
  moduleTitleFr?: string | null;
  sourceQuestionRef?: string | null;
  preferredPage?: number | null;
  fileName?: string | null;
}): AutoAttachConfidenceResult {
  return shouldAllowAutoAttachPageMatch(input);
}

function encodeCanvasToCompressedDataUrl(canvas: HTMLCanvasElement): {
  imageDataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg';
} {
  const webp = canvas.toDataURL('image/webp', WEBP_QUALITY);
  if (webp.startsWith('data:image/webp')) {
    return { imageDataUrl: webp, mimeType: 'image/webp' };
  }
  const jpeg = canvas.toDataURL('image/jpeg', JPEG_FALLBACK_QUALITY);
  return { imageDataUrl: jpeg, mimeType: 'image/jpeg' };
}

/**
 * Compresses any browser image File/Blob (PNG/JPG/WebP) to a lightweight WebP data URL
 * capped at `maxWidth` px (default 1100px) so Turso storage stays lean.
 */
export async function compressImageBlobToWebp(
  blob: Blob,
  maxWidth = MAX_RENDER_WIDTH
): Promise<{
  imageDataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg';
  width: number;
  height: number;
}> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Impossible de charger le fichier image.'));
      el.src = objectUrl;
    });

    const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexte canvas 2D indisponible.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const encoded = encodeCanvasToCompressedDataUrl(canvas);
    return {
      ...encoded,
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface CachedDrivePdfEntry {
  pdf: PDFDocumentProxy;
  pageTexts: string[];
  numPages: number;
}

/**
 * In-memory per-run cache so each Drive PDF is downloaded and parsed ONCE per batch run.
 */
export class DrivePdfPageRenderCache {
  private readonly pdfCache = new Map<string, CachedDrivePdfEntry>();
  private readonly imageCache = new Map<string, RenderedPageResult>();

  async downloadDriveFileBlob(driveFileId: string, accessToken: string): Promise<{ blob: Blob; mimeType: string }> {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!res.ok) {
      const err: Error & { status?: number } = new Error(
        `Drive download failed (${res.status})`
      );
      err.status = res.status;
      throw err;
    }
    const blob = await res.blob();
    const mimeType = (res.headers.get('content-type') || blob.type || '').toLowerCase();
    return { blob, mimeType };
  }

  async loadPdf(driveFileId: string, accessToken: string): Promise<CachedDrivePdfEntry> {
    const cached = this.pdfCache.get(driveFileId);
    if (cached) return cached;

    ensurePdfWorkerConfigured();
    const { blob } = await this.downloadDriveFileBlob(driveFileId, accessToken);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const loadingTask = getDocument({ data: bytes });
    const pdf = await loadingTask.promise;

    const pageTexts: string[] = [];
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
      try {
        const page = await pdf.getPage(pageNum);
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ');
        pageTexts.push(text);
      } catch {
        pageTexts.push('');
      }
    }

    const entry: CachedDrivePdfEntry = {
      pdf,
      pageTexts,
      numPages: pdf.numPages,
    };
    this.pdfCache.set(driveFileId, entry);
    return entry;
  }

  async renderPdfPage(
    driveFileId: string,
    pageNumber: number,
    accessToken: string
  ): Promise<RenderedPageResult> {
    const safePage = Math.max(1, Math.floor(pageNumber));
    const cacheKey = `${driveFileId}:${safePage}`;
    const existing = this.imageCache.get(cacheKey);
    if (existing) return existing;

    const entry = await this.loadPdf(driveFileId, accessToken);
    const clampedPage = Math.min(Math.max(1, safePage), entry.numPages);
    const page = await entry.pdf.getPage(clampedPage);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.0, Math.max(0.75, MAX_RENDER_WIDTH / Math.max(1, baseViewport.width)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexte canvas 2D indisponible.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvas, canvasContext: ctx, viewport }).promise;

    const encoded = encodeCanvasToCompressedDataUrl(canvas);
    const rendered: RenderedPageResult = {
      imageDataUrl: encoded.imageDataUrl,
      mimeType: encoded.mimeType,
      width: canvas.width,
      height: canvas.height,
      pageNumber: clampedPage,
      numPages: entry.numPages,
    };
    this.imageCache.set(cacheKey, rendered);
    return rendered;
  }

  async renderDriveFileAsBestPage(params: {
    driveFileId: string;
    driveMimeType?: string | null;
    accessToken: string;
    stem: string;
    sourceQuestionRef?: string | null;
    preferredPage?: number | null;
  }): Promise<RenderedPageResult> {
    const mime = (params.driveMimeType ?? '').toLowerCase();
    if (mime.startsWith('image/')) {
      const cacheKey = `${params.driveFileId}:1`;
      const existing = this.imageCache.get(cacheKey);
      if (existing) return existing;

      const { blob } = await this.downloadDriveFileBlob(params.driveFileId, params.accessToken);
      const compressed = await compressImageBlobToWebp(blob);
      const result: RenderedPageResult = {
        ...compressed,
        pageNumber: 1,
        numPages: 1,
      };
      this.imageCache.set(cacheKey, result);
      return result;
    }

    const entry = await this.loadPdf(params.driveFileId, params.accessToken);
    const chosenPage =
      params.preferredPage && params.preferredPage >= 1 && params.preferredPage <= entry.numPages
        ? params.preferredPage
        : pickBestMatchingPageNumber(
            entry.pageTexts,
            params.stem,
            params.sourceQuestionRef,
            params.preferredPage
          );

    return this.renderPdfPage(params.driveFileId, chosenPage, params.accessToken);
  }

  async dispose(): Promise<void> {
    for (const entry of this.pdfCache.values()) {
      try {
        const doc = entry.pdf as unknown as { destroy?: () => Promise<void>; cleanup?: () => Promise<void> };
        if (typeof doc.destroy === 'function') {
          await doc.destroy();
        } else if (typeof doc.cleanup === 'function') {
          await doc.cleanup();
        }
      } catch {
        // ignore cleanup errors
      }
    }
    this.pdfCache.clear();
    this.imageCache.clear();
  }
}

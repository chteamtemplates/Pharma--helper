import { eq, sql } from 'drizzle-orm';
import { parseGoogleDriveUrl } from '../../lib/googleDriveUrl';
import { withDbRetry, type DatabaseConnection } from '../db/client';
import { revisionPdfCache } from '../db/schema';

export const DRIVE_PDF_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
export const DRIVE_PDF_TIMEOUT_MS = 20_000; // 20 seconds
export const DRIVE_PDF_MAX_TEXT_CHARS = 60_000;
export const DRIVE_PDF_MIN_READABLE_CHARS = 40;
const MAX_REDIRECTS = 5;
const PDF_MAGIC_BYTES = Buffer.from('%PDF-');

export type DrivePdfErrorCode =
  | 'DRIVE_PDF_INVALID_URL'
  | 'DRIVE_PDF_NOT_PDF_RESOURCE'
  | 'DRIVE_PDF_NOT_PUBLIC'
  | 'DRIVE_PDF_TOO_LARGE'
  | 'DRIVE_PDF_SCANNED_OR_EMPTY'
  | 'DRIVE_PDF_INVALID_FORMAT'
  | 'DRIVE_PDF_TIMEOUT'
  | 'DRIVE_PDF_FETCH_FAILED';

export class DrivePdfImportError extends Error {
  constructor(
    public readonly code: DrivePdfErrorCode,
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'DrivePdfImportError';
  }
}

const ALLOWED_GOOGLE_DOWNLOAD_HOSTS = new Set([
  'drive.google.com',
  'drive.usercontent.google.com',
  'www.googleapis.com',
]);

/**
 * Strictly validates that a URL uses HTTPS and points only to a verified Google
 * Drive download host (prevents SSRF via arbitrary DB values or redirects).
 */
export function isAllowedGoogleDownloadUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_GOOGLE_DOWNLOAD_HOSTS.has(host)) return parsed;
  if (host.endsWith('.googleusercontent.com')) return parsed;
  return null;
}

/**
 * Extracts and validates the Google Drive fileId from a revision_resources URL.
 * Rejects non-Drive URLs, spoofed hosts, javascript:/data: URLs, and invalid IDs.
 */
export function extractVerifiedDriveFileId(rawUrl: string): string {
  let parsed;
  try {
    parsed = parseGoogleDriveUrl(rawUrl);
  } catch {
    throw new DrivePdfImportError(
      'DRIVE_PDF_INVALID_URL',
      400,
      'This resource does not have a valid Google Drive URL.'
    );
  }
  if (!parsed.driveFileId || !/^[A-Za-z0-9_-]{10,120}$/.test(parsed.driveFileId)) {
    throw new DrivePdfImportError(
      'DRIVE_PDF_INVALID_URL',
      400,
      'This resource is not hosted on a verified Google Drive file link.'
    );
  }
  return parsed.driveFileId;
}

function buildPublicDriveDownloadUrl(driveFileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveFileId)}`;
}

function buildDriveApiDownloadUrl(driveFileId: string, apiKey: string): string {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media&key=${encodeURIComponent(apiKey)}`;
}

function decodeHtmlAttr(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Attempts to extract Google Drive's virus-scan confirmation URL from an HTML warning
 * page (large files). Returns null for login walls / permission errors.
 */
export function extractDriveVirusScanConfirmUrl(
  html: string,
  driveFileId: string
): string | null {
  const lower = html.toLowerCase();
  const looksLikeLoginWall =
    lower.includes('servicelogin') ||
    lower.includes('accounts.google.com/signin') ||
    lower.includes('you need access') ||
    lower.includes('request access') ||
    lower.includes("vous n'avez pas accès") ||
    lower.includes('demander l’accès') ||
    lower.includes('demander l\'accès');
  if (looksLikeLoginWall && !lower.includes('download-form')) {
    return null;
  }

  // Pattern 1: Modern drive.usercontent.google.com confirmation form
  const formMatch = html.match(
    /<form[^>]*id=["']download-form["'][^>]*action=["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i
  );
  if (formMatch?.[1]) {
    const actionUrl = isAllowedGoogleDownloadUrl(decodeHtmlAttr(formMatch[1]));
    if (actionUrl) {
      const inputs = formMatch[2] ?? '';
      const inputRe = /<input[^>]*>/gi;
      let inputMatch: RegExpExecArray | null;
      while ((inputMatch = inputRe.exec(inputs)) !== null) {
        const tag = inputMatch[0];
        const nameMatch = tag.match(/\bname=["']([^"']+)["']/i);
        const valueMatch = tag.match(/\bvalue=["']([^"']*)["']/i);
        if (nameMatch?.[1]) {
          actionUrl.searchParams.set(nameMatch[1], decodeHtmlAttr(valueMatch?.[1] ?? ''));
        }
      }
      if (!actionUrl.searchParams.has('id')) {
        actionUrl.searchParams.set('id', driveFileId);
      }
      return actionUrl.toString();
    }
  }

  // Pattern 2: Classic confirm=<token> link
  const hrefMatch = html.match(/href=["']([^"']*confirm=[^"']+)["']/i);
  if (hrefMatch?.[1]) {
    const rawHref = decodeHtmlAttr(hrefMatch[1]);
    const resolved = rawHref.startsWith('/')
      ? `https://drive.google.com${rawHref}`
      : rawHref;
    const verified = isAllowedGoogleDownloadUrl(resolved);
    if (verified) return verified.toString();
  }

  const confirmTokenMatch = html.match(/[?&]confirm=([0-9A-Za-z_-]{1,32})/);
  if (confirmTokenMatch?.[1]) {
    const uuidMatch = html.match(/[?&]uuid=([0-9A-Za-z_-]{1,100})/);
    const url = new URL('https://drive.google.com/uc');
    url.searchParams.set('export', 'download');
    url.searchParams.set('id', driveFileId);
    url.searchParams.set('confirm', confirmTokenMatch[1]);
    if (uuidMatch?.[1]) {
      url.searchParams.set('uuid', uuidMatch[1]);
    }
    return url.toString();
  }

  return null;
}

async function readResponseWithLimit(
  res: Response,
  maxBytes: number
): Promise<Buffer> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new DrivePdfImportError(
        'DRIVE_PDF_TOO_LARGE',
        413,
        'The Google Drive PDF exceeds the 10 MB limit.'
      );
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new DrivePdfImportError(
            'DRIVE_PDF_TOO_LARGE',
            413,
            'The Google Drive PDF exceeds the 10 MB limit.'
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
  }

  const ab = await res.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    throw new DrivePdfImportError(
      'DRIVE_PDF_TOO_LARGE',
      413,
      'The Google Drive PDF exceeds the 10 MB limit.'
    );
  }
  return Buffer.from(ab);
}

function looksLikeHtmlBuffer(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<script')
  );
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export interface FetchDrivePdfOptions {
  fetchImpl?: typeof fetch;
  apiKey?: string | null;
  maxBytes?: number;
  timeoutMs?: number;
}

/**
 * Fetches a verified public Google Drive PDF with strict SSRF host allowlisting,
 * manual redirect checks, virus-scan confirm handling, 10 MB streaming cap,
 * 20s timeout, and `%PDF-` magic-byte verification.
 */
export async function fetchGoogleDrivePdfBuffer(
  driveFileId: string,
  options: FetchDrivePdfOptions = {}
): Promise<Buffer> {
  if (!/^[A-Za-z0-9_-]{10,120}$/.test(driveFileId)) {
    throw new DrivePdfImportError(
      'DRIVE_PDF_INVALID_URL',
      400,
      'Invalid Google Drive file ID.'
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? DRIVE_PDF_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DRIVE_PDF_TIMEOUT_MS;
  const trimmedApiKey = options.apiKey?.trim() || '';

  const candidateUrls: string[] = [];
  if (trimmedApiKey) {
    candidateUrls.push(buildDriveApiDownloadUrl(driveFileId, trimmedApiKey));
  }
  candidateUrls.push(buildPublicDriveDownloadUrl(driveFileId));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let lastError: DrivePdfImportError | null = null;

  try {
    for (let cIdx = 0; cIdx < candidateUrls.length; cIdx++) {
      let currentUrl = candidateUrls[cIdx];
      let triedConfirmPage = false;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const verifiedUrl = isAllowedGoogleDownloadUrl(currentUrl);
        if (!verifiedUrl) {
          throw new DrivePdfImportError(
            'DRIVE_PDF_NOT_PUBLIC',
            422,
            'Google Drive redirected outside allowed download domains.'
          );
        }

        let res: Response;
        try {
          res = await fetchImpl(verifiedUrl.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {
              Accept: 'application/pdf,application/octet-stream,*/*;q=0.5',
              'User-Agent': 'PharmaHelper-Studio/1.0',
            },
          });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            throw new DrivePdfImportError(
              'DRIVE_PDF_TIMEOUT',
              504,
              'Downloading the PDF from Google Drive timed out.'
            );
          }
          throw new DrivePdfImportError(
            'DRIVE_PDF_FETCH_FAILED',
            502,
            'Unable to reach Google Drive to download this PDF.'
          );
        }

        if (isRedirectStatus(res.status)) {
          const location = res.headers.get('location');
          await res.body?.cancel().catch(() => undefined);
          if (!location) {
            throw new DrivePdfImportError(
              'DRIVE_PDF_FETCH_FAILED',
              502,
              'Google Drive returned an incomplete redirect.'
            );
          }
          let resolved: URL;
          try {
            resolved = new URL(location, verifiedUrl.toString());
          } catch {
            throw new DrivePdfImportError(
              'DRIVE_PDF_NOT_PUBLIC',
              422,
              'Google Drive returned an invalid redirect target.'
            );
          }
          if (resolved.hostname.toLowerCase() === 'accounts.google.com') {
            throw new DrivePdfImportError(
              'DRIVE_PDF_NOT_PUBLIC',
              422,
              'This Google Drive PDF is not publicly accessible.'
            );
          }
          if (!isAllowedGoogleDownloadUrl(resolved.toString())) {
            throw new DrivePdfImportError(
              'DRIVE_PDF_NOT_PUBLIC',
              422,
              'Google Drive redirected to an unverified host.'
            );
          }
          currentUrl = resolved.toString();
          continue;
        }

        if (res.status === 401 || res.status === 403 || res.status === 404) {
          await res.body?.cancel().catch(() => undefined);
          lastError = new DrivePdfImportError(
            'DRIVE_PDF_NOT_PUBLIC',
            422,
            'This Google Drive PDF is not publicly accessible.'
          );
          // If the Drive API key attempt failed, fall back to the public uc?export=download endpoint once
          if (cIdx < candidateUrls.length - 1) {
            break;
          }
          throw lastError;
        }

        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          lastError = new DrivePdfImportError(
            'DRIVE_PDF_FETCH_FAILED',
            502,
            `Google Drive returned HTTP ${res.status}.`
          );
          if (cIdx < candidateUrls.length - 1) {
            break;
          }
          throw lastError;
        }

        const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
        const buffer = await readResponseWithLimit(res, maxBytes);

        const isHtml = contentType.includes('text/html') || looksLikeHtmlBuffer(buffer);
        if (isHtml) {
          const html = buffer.subarray(0, Math.min(buffer.length, 64 * 1024)).toString('utf8');
          if (!triedConfirmPage) {
            const confirmUrl = extractDriveVirusScanConfirmUrl(html, driveFileId);
            if (confirmUrl) {
              triedConfirmPage = true;
              currentUrl = confirmUrl;
              continue;
            }
          }
          throw new DrivePdfImportError(
            'DRIVE_PDF_NOT_PUBLIC',
            422,
            'This Google Drive file returned an HTML page instead of a PDF (file may be private or restricted).'
          );
        }

        if (
          buffer.length < PDF_MAGIC_BYTES.length ||
          !buffer.subarray(0, 5).equals(PDF_MAGIC_BYTES)
        ) {
          throw new DrivePdfImportError(
            'DRIVE_PDF_INVALID_FORMAT',
            422,
            'The downloaded Google Drive file is not a valid PDF.'
          );
        }

        return buffer;
      }

      if (cIdx === candidateUrls.length - 1) {
        break;
      }
    }

    throw (
      lastError ??
      new DrivePdfImportError(
        'DRIVE_PDF_FETCH_FAILED',
        502,
        'Unable to download the PDF from Google Drive.'
      )
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Strips pdf-parse page footer artifacts (`-- 1 of 12 --`) when checking whether
 * a PDF actually contains readable text vs being a scanned image PDF.
 */
export function countMeaningfulPdfChars(rawText: string): number {
  const stripped = rawText
    .replace(/--\s*\d+\s+(?:of|sur)\s+\d+\s*--/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length;
}

export async function ensureRevisionPdfCacheTable(conn: DatabaseConnection): Promise<void> {
  await conn.db.run(sql`
    CREATE TABLE IF NOT EXISTS revision_pdf_cache (
      resource_id TEXT PRIMARY KEY NOT NULL REFERENCES revision_resources(id) ON DELETE CASCADE,
      drive_file_id TEXT NOT NULL,
      extracted_text TEXT NOT NULL,
      char_count INTEGER NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      extracted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);
  await conn.db.run(sql`
    CREATE INDEX IF NOT EXISTS idx_revision_pdf_cache_drive_file
    ON revision_pdf_cache (drive_file_id)
  `);
}

export interface PdfExtractionResult {
  text: string;
  pageCount: number;
}

export interface LoadOrExtractRevisionPdfResult {
  driveFileId: string;
  extractedText: string;
  charCount: number;
  pageCount: number;
  extractedAt: string;
  cacheHit: boolean;
}

/**
 * Loads extracted text from `revision_pdf_cache` if valid for the current
 * `drive_file_id`; otherwise fetches from Google Drive, extracts text using
 * the shared Study Studio PDF extractor, validates readability, and caches it.
 */
export async function loadOrExtractRevisionPdf(
  conn: DatabaseConnection,
  resource: { id: string; fileUrl: string; fileFormat: string },
  extractPdf: (buffer: Buffer) => Promise<PdfExtractionResult>,
  fetchOptions: FetchDrivePdfOptions = {}
): Promise<LoadOrExtractRevisionPdfResult> {
  if (resource.fileFormat.toLowerCase() !== 'pdf') {
    throw new DrivePdfImportError(
      'DRIVE_PDF_NOT_PDF_RESOURCE',
      400,
      'Only PDF resources can be imported automatically.'
    );
  }

  const driveFileId = extractVerifiedDriveFileId(resource.fileUrl);
  await ensureRevisionPdfCacheTable(conn);

  const cachedRows = await withDbRetry(() =>
    conn.db
      .select({
        driveFileId: revisionPdfCache.driveFileId,
        extractedText: revisionPdfCache.extractedText,
        charCount: revisionPdfCache.charCount,
        pageCount: revisionPdfCache.pageCount,
        extractedAt: revisionPdfCache.extractedAt,
      })
      .from(revisionPdfCache)
      .where(eq(revisionPdfCache.resourceId, resource.id))
      .limit(1)
  );

  const cached = cachedRows[0];
  if (
    cached &&
    cached.driveFileId === driveFileId &&
    countMeaningfulPdfChars(cached.extractedText) >= DRIVE_PDF_MIN_READABLE_CHARS
  ) {
    return {
      driveFileId,
      extractedText: cached.extractedText,
      charCount: Number(cached.charCount ?? cached.extractedText.length),
      pageCount: Number(cached.pageCount ?? 0),
      extractedAt: cached.extractedAt,
      cacheHit: true,
    };
  }

  const pdfBuffer = await fetchGoogleDrivePdfBuffer(driveFileId, {
    ...fetchOptions,
    apiKey:
      fetchOptions.apiKey !== undefined
        ? fetchOptions.apiKey
        : process.env.GOOGLE_DRIVE_API_KEY,
  });

  let extraction: PdfExtractionResult;
  try {
    extraction = await extractPdf(pdfBuffer);
  } catch (err) {
    if (err instanceof DrivePdfImportError) throw err;
    if (err instanceof Error && err.message === 'INVALID_PDF_SIGNATURE') {
      throw new DrivePdfImportError(
        'DRIVE_PDF_INVALID_FORMAT',
        422,
        'The downloaded Google Drive file is not a valid PDF.'
      );
    }
    throw new DrivePdfImportError(
      'DRIVE_PDF_SCANNED_OR_EMPTY',
      422,
      'Unable to extract readable text from this PDF.'
    );
  }

  const cleanedText = extraction.text.trim().slice(0, DRIVE_PDF_MAX_TEXT_CHARS);
  if (countMeaningfulPdfChars(cleanedText) < DRIVE_PDF_MIN_READABLE_CHARS) {
    throw new DrivePdfImportError(
      'DRIVE_PDF_SCANNED_OR_EMPTY',
      422,
      'This PDF appears to be scanned or contains no extractable text.'
    );
  }

  const charCount = cleanedText.length;
  const pageCount = Math.max(0, Math.round(Number(extraction.pageCount) || 0));
  const extractedAt = new Date().toISOString();

  await withDbRetry(() =>
    conn.db
      .insert(revisionPdfCache)
      .values({
        resourceId: resource.id,
        driveFileId,
        extractedText: cleanedText,
        charCount,
        pageCount,
        extractedAt,
      })
      .onConflictDoUpdate({
        target: revisionPdfCache.resourceId,
        set: {
          driveFileId,
          extractedText: cleanedText,
          charCount,
          pageCount,
          extractedAt,
        },
      })
  );

  return {
    driveFileId,
    extractedText: cleanedText,
    charCount,
    pageCount,
    extractedAt,
    cacheHit: false,
  };
}

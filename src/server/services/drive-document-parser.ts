import JSZip from 'jszip';
import type { DriveInspectionStatus } from '../../lib/driveDiscoveryHelpers';
import { repairUtf8Mojibake } from '../../lib/questionSourceExtractor';

export const MAX_INSPECTED_FILE_BYTES = 20 * 1024 * 1024; // 20 MB safety cap
const MAX_PDF_PAGES = 60;

export interface ParsedDriveDocument {
  inspectionStatus: DriveInspectionStatus;
  inspectionNote: string;
  text: string;
  pageCount: number | null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : '';
    });
}

function extractXmlTextRuns(xml: string, paragraphTag: string, textTagPattern: RegExp): string {
  const paragraphs = xml.split(new RegExp(`<\\/${paragraphTag}>`, 'i'));
  const lines: string[] = [];
  for (const p of paragraphs) {
    const tokens: string[] = [];
    let match: RegExpExecArray | null;
    const re = new RegExp(textTagPattern.source, 'gi');
    while ((match = re.exec(p)) !== null) {
      const decoded = repairUtf8Mojibake(decodeXmlEntities(match[1] ?? '')).trim();
      if (decoded) tokens.push(decoded);
    }
    const line = tokens.join(' ').replace(/\s+/g, ' ').trim();
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

function sortNumericArchivePaths(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const numA = Number(a.match(/(\d+)\.xml$/i)?.[1] ?? 0);
    const numB = Number(b.match(/(\d+)\.xml$/i)?.[1] ?? 0);
    return numA - numB || a.localeCompare(b);
  });
}

async function parsePdfBuffer(buffer: Buffer): Promise<ParsedDriveDocument> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      verbosity: 0,
    });
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages ?? 0;
    const pagesToRead = Math.min(totalPages, MAX_PDF_PAGES);
    const chunks: string[] = [];

    for (let pageIdx = 1; pageIdx <= pagesToRead; pageIdx += 1) {
      const page = await pdf.getPage(pageIdx);
      const content = await page.getTextContent();
      const pageStrings: string[] = [];
      for (const item of content.items as Array<{ str?: string; hasEOL?: boolean }>) {
        if (typeof item.str === 'string' && item.str.trim()) {
          pageStrings.push(repairUtf8Mojibake(item.str));
        }
        if (item.hasEOL) {
          pageStrings.push('\n');
        }
      }
      chunks.push(pageStrings.join(' '));
    }

    if (typeof (pdf as { cleanup?: () => Promise<void> }).cleanup === 'function') {
      await (pdf as { cleanup: () => Promise<void> }).cleanup();
    }
    if (typeof loadingTask.destroy === 'function') {
      await loadingTask.destroy();
    }

    const fullText = repairUtf8Mojibake(chunks.join('\n'))
      .replace(/[ \t]+\n/g, '\n')
      .trim();
    const meaningfulChars = fullText.replace(/[\s\p{P}\p{S}]/gu, '').length;

    if (totalPages > 0 && meaningfulChars < 35) {
      return {
        inspectionStatus: 'scanned_pdf_review',
        inspectionNote: `PDF contains ${totalPages} page(s) with minimal embedded text (${meaningfulChars} chars) — likely a scanned PDF requiring manual review/OCR.`,
        text: '',
        pageCount: totalPages,
      };
    }

    const truncatedNote =
      totalPages > MAX_PDF_PAGES
        ? `Inspected first ${MAX_PDF_PAGES} of ${totalPages} PDF pages.`
        : `Inspected ${totalPages} PDF page(s).`;

    return {
      inspectionStatus: 'inspected',
      inspectionNote: truncatedNote,
      text: fullText,
      pageCount: totalPages,
    };
  } catch (err) {
    return {
      inspectionStatus: 'error',
      inspectionNote: `Failed to parse PDF: ${err instanceof Error ? err.message : 'Unknown error'}`,
      text: '',
      pageCount: null,
    };
  }
}

async function parseDocxBuffer(buffer: Buffer): Promise<ParsedDriveDocument> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const xmlFiles = sortNumericArchivePaths(
      Object.keys(zip.files).filter((p) => /^word\/(?:document|header\d+|footer\d+)\.xml$/i.test(p))
    );
    if (xmlFiles.length === 0) {
      return {
        inspectionStatus: 'error',
        inspectionNote: 'DOCX archive missing word/document.xml',
        text: '',
        pageCount: null,
      };
    }

    const sections: string[] = [];
    for (const filePath of xmlFiles) {
      const xml = await zip.files[filePath].async('string');
      const extracted = extractXmlTextRuns(xml, 'w:p', /<w:t[^>]*>([\s\S]*?)<\/w:t>/gi);
      if (extracted) sections.push(extracted);
    }

    const text = sections.join('\n').trim();
    if (!text) {
      return {
        inspectionStatus: 'scanned_pdf_review',
        inspectionNote: 'DOCX document contained no extractable text runs (possibly image-only) — manual review needed.',
        text: '',
        pageCount: null,
      };
    }

    return {
      inspectionStatus: 'inspected',
      inspectionNote: 'Extracted DOCX text.',
      text,
      pageCount: null,
    };
  } catch (err) {
    return {
      inspectionStatus: 'error',
      inspectionNote: `Failed to parse DOCX: ${err instanceof Error ? err.message : 'Unknown error'}`,
      text: '',
      pageCount: null,
    };
  }
}

async function parsePptxBuffer(buffer: Buffer): Promise<ParsedDriveDocument> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const slideFiles = sortNumericArchivePaths(
      Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    );
    const noteFiles = sortNumericArchivePaths(
      Object.keys(zip.files).filter((p) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(p))
    );

    if (slideFiles.length === 0) {
      return {
        inspectionStatus: 'error',
        inspectionNote: 'PPTX archive contains no slides',
        text: '',
        pageCount: 0,
      };
    }

    const parts: string[] = [];
    for (const path of [...slideFiles.slice(0, 120), ...noteFiles.slice(0, 120)]) {
      const xml = await zip.files[path].async('string');
      const extracted = extractXmlTextRuns(xml, 'a:p', /<a:t[^>]*>([\s\S]*?)<\/a:t>/gi);
      if (extracted) parts.push(extracted);
    }

    const text = parts.join('\n').trim();
    if (!text) {
      return {
        inspectionStatus: 'scanned_pdf_review',
        inspectionNote: `PPTX (${slideFiles.length} slides) contained no extractable text — slides may consist of embedded images.`,
        text: '',
        pageCount: slideFiles.length,
      };
    }

    return {
      inspectionStatus: 'inspected',
      inspectionNote: `Extracted text from ${slideFiles.length} slide(s).`,
      text,
      pageCount: slideFiles.length,
    };
  } catch (err) {
    return {
      inspectionStatus: 'error',
      inspectionNote: `Failed to parse PPTX: ${err instanceof Error ? err.message : 'Unknown error'}`,
      text: '',
      pageCount: null,
    };
  }
}

async function parseXlsxBuffer(buffer: Buffer): Promise<ParsedDriveDocument> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const sharedStringsFile = zip.files['xl/sharedStrings.xml'];
    const sharedStrings: string[] = [];
    if (sharedStringsFile) {
      const ssXml = await sharedStringsFile.async('string');
      const siBlocks = ssXml.split(/<\/si>/i);
      for (const block of siBlocks) {
        const textPieces: string[] = [];
        const re = /<t[^>]*>([\s\S]*?)<\/t>/gi;
        let m: RegExpExecArray | null;
        while ((m = re.exec(block)) !== null) {
          textPieces.push(repairUtf8Mojibake(decodeXmlEntities(m[1] ?? '')));
        }
        const joined = textPieces.join('').replace(/\s+/g, ' ').trim();
        if (joined || sharedStrings.length > 0) {
          sharedStrings.push(joined);
        }
      }
    }

    const sheetFiles = sortNumericArchivePaths(
      Object.keys(zip.files).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
    );
    if (sheetFiles.length === 0) {
      return {
        inspectionStatus: 'error',
        inspectionNote: 'XLSX archive contains no worksheets',
        text: '',
        pageCount: 0,
      };
    }

    const lines: string[] = [];
    for (const sheetPath of sheetFiles.slice(0, 20)) {
      const xml = await zip.files[sheetPath].async('string');
      const rows = xml.split(/<\/row>/i);
      for (const row of rows.slice(0, 400)) {
        const cellValues: string[] = [];
        const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(row)) !== null) {
          const attrs = cm[1] ?? '';
          const body = cm[2] ?? '';
          const typeMatch = attrs.match(/\bt="([^"]+)"/i);
          const cellType = typeMatch?.[1] ?? '';

          if (cellType === 'inlineStr') {
            const tMatch = body.match(/<t[^>]*>([\s\S]*?)<\/t>/i);
            const val = repairUtf8Mojibake(decodeXmlEntities(tMatch?.[1] ?? '')).trim();
            if (val) cellValues.push(val);
          } else {
            const vMatch = body.match(/<v>([\s\S]*?)<\/v>/i);
            const rawVal = repairUtf8Mojibake(decodeXmlEntities(vMatch?.[1] ?? '')).trim();
            if (!rawVal) continue;
            if (cellType === 's') {
              const idx = Number(rawVal);
              const str = Number.isInteger(idx) ? sharedStrings[idx] : undefined;
              if (str) cellValues.push(str);
            } else {
              cellValues.push(rawVal);
            }
          }
        }
        if (cellValues.length > 0) {
          lines.push(cellValues.join(' | '));
        }
      }
    }

    const text = repairUtf8Mojibake(lines.join('\n')).trim();
    if (!text) {
      return {
        inspectionStatus: 'unsupported_format',
        inspectionNote: 'Spreadsheet contains no readable cell values.',
        text: '',
        pageCount: sheetFiles.length,
      };
    }

    return {
      inspectionStatus: 'inspected',
      inspectionNote: `Extracted text from ${sheetFiles.length} worksheet(s).`,
      text,
      pageCount: sheetFiles.length,
    };
  } catch (err) {
    return {
      inspectionStatus: 'error',
      inspectionNote: `Failed to parse XLSX: ${err instanceof Error ? err.message : 'Unknown error'}`,
      text: '',
      pageCount: null,
    };
  }
}

export function getGoogleWorkspaceExportTarget(mimeType: string): {
  exportMime: string;
  label: string;
} | null {
  switch (mimeType) {
    case 'application/vnd.google-apps.document':
      return { exportMime: 'text/plain', label: 'Google Docs (exported as text)' };
    case 'application/vnd.google-apps.presentation':
      return { exportMime: 'text/plain', label: 'Google Slides (exported as text)' };
    case 'application/vnd.google-apps.spreadsheet':
      return { exportMime: 'text/csv', label: 'Google Sheets (exported as CSV)' };
    default:
      return null;
  }
}

export function isInspectableDriveMimeType(mimeType: string, fileName: string): boolean {
  const lower = mimeType.toLowerCase();
  const ext = fileName.toLowerCase().split('.').pop() ?? '';

  if (getGoogleWorkspaceExportTarget(lower)) return true;
  if (lower === 'application/pdf' || ext === 'pdf') return true;
  if (
    lower === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    return true;
  }
  if (
    lower === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    ext === 'pptx'
  ) {
    return true;
  }
  if (
    lower === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    ext === 'xlsx'
  ) {
    return true;
  }
  if (
    lower.startsWith('text/') ||
    lower === 'application/json' ||
    ['txt', 'md', 'csv', 'json', 'tsv'].includes(ext)
  ) {
    return true;
  }
  return false;
}

export async function parseDriveDocumentBuffer(params: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}): Promise<ParsedDriveDocument> {
  const lower = params.mimeType.toLowerCase();
  const ext = params.fileName.toLowerCase().split('.').pop() ?? '';

  if (lower === 'application/pdf' || ext === 'pdf') {
    return parsePdfBuffer(params.buffer);
  }
  if (
    lower === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  ) {
    return parseDocxBuffer(params.buffer);
  }
  if (
    lower === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    ext === 'pptx'
  ) {
    return parsePptxBuffer(params.buffer);
  }
  if (
    lower === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    ext === 'xlsx'
  ) {
    return parseXlsxBuffer(params.buffer);
  }

  if (
    getGoogleWorkspaceExportTarget(lower) ||
    lower.startsWith('text/') ||
    lower === 'application/json' ||
    ['txt', 'md', 'csv', 'json', 'tsv'].includes(ext)
  ) {
    let decodedText = '';
    try {
      decodedText = new TextDecoder('utf-8', { fatal: true }).decode(params.buffer);
    } catch {
      decodedText = new TextDecoder('windows-1252').decode(params.buffer);
    }
    const text = repairUtf8Mojibake(decodedText).trim();
    if (!text) {
      return {
        inspectionStatus: 'unsupported_format',
        inspectionNote: 'Document returned empty text.',
        text: '',
        pageCount: null,
      };
    }
    return {
      inspectionStatus: 'inspected',
      inspectionNote: 'Extracted plain/exported text.',
      text,
      pageCount: null,
    };
  }

  return {
    inspectionStatus: 'unsupported_format',
    inspectionNote: `Unsupported file format (${params.mimeType || ext || 'unknown'}) — flagged for manual review.`,
    text: '',
    pageCount: null,
  };
}

export interface ParsedDriveUrl {
  driveFileId: string | null;
  viewUrl: string;
  previewUrl: string | null;
  downloadUrl: string | null;
}

const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;

const GOOGLE_DRIVE_HOSTS = new Set([
  'drive.google.com',
  'drive.usercontent.google.com',
]);

function extractDriveFileIdFromUrl(parsed: URL): string | null {
  const hostname = parsed.hostname.toLowerCase();
  if (!GOOGLE_DRIVE_HOSTS.has(hostname)) {
    return null;
  }

  // Matches /file/d/<ID>/view, /file/d/<ID>/preview, /file/d/<ID>
  const filePathMatch = parsed.pathname.match(/\/file\/d\/([^/?#]+)/i);
  if (filePathMatch?.[1]) {
    const candidate = filePathMatch[1].trim();
    return DRIVE_FILE_ID_RE.test(candidate) ? candidate : null;
  }

  // Matches /open?id=<ID>, /uc?id=<ID>, /uc?export=download&id=<ID>, /download?id=<ID>
  if (/^\/(open|uc|download)\/?$/i.test(parsed.pathname)) {
    const idParam = parsed.searchParams.get('id')?.trim();
    if (idParam && DRIVE_FILE_ID_RE.test(idParam)) {
      return idParam;
    }
  }

  return null;
}

/**
 * Safely validates an external resource URL and normalizes Google Drive file links
 * into canonical view, preview, and download URLs.
 * Rejects `javascript:`, `data:`, and any non-http(s) URLs.
 */
export function parseGoogleDriveUrl(rawUrl: string): ParsedDriveUrl {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new Error('URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format');
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are allowed');
  }

  const driveFileId = extractDriveFileIdFromUrl(parsed);
  if (driveFileId) {
    return {
      driveFileId,
      viewUrl: `https://drive.google.com/file/d/${driveFileId}/view`,
      previewUrl: `https://drive.google.com/file/d/${driveFileId}/preview`,
      downloadUrl: `https://drive.google.com/uc?export=download&id=${driveFileId}`,
    };
  }

  return {
    driveFileId: null,
    viewUrl: parsed.toString(),
    previewUrl: null,
    downloadUrl: null,
  };
}

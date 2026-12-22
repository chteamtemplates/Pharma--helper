export const STUDY_YEARS = [1, 2, 3, 4, 5, 6] as const;
export type StudyYearNumber = (typeof STUDY_YEARS)[number];

export type DriveLinkTestStatus =
  | 'untested'
  | 'reachable'
  | 'restricted'
  | 'not_found'
  | 'invalid'
  | 'unreachable';

export type DriveUrlErrorCode =
  | 'INVALID_URL'
  | 'UNSAFE_SCHEME'
  | 'EMBEDDED_CREDENTIALS'
  | 'UNSUPPORTED_HOST'
  | 'UNSUPPORTED_PORT'
  | 'NOT_A_FOLDER_URL'
  | 'INVALID_FOLDER_ID';

export interface DriveUrlValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  folderId: string | null;
  errorCode: DriveUrlErrorCode | null;
}

const FOLDER_PATH_REGEX = /^\/drive(?:\/u\/(\d+))?\/folders\/([^/?#]+)\/?$/;
const FOLDER_ID_REGEX = /^[A-Za-z0-9_-]{10,128}$/;
const ALLOWED_QUERY_KEYS = new Set(['usp', 'resourcekey']);

export function isValidStudyYear(year: number): year is StudyYearNumber {
  return Number.isInteger(year) && year >= 1 && year <= 6;
}

export function isAllowedGoogleRedirectHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'drive.google.com' || lower === 'accounts.google.com';
}

export function validateGoogleDriveFolderUrl(raw: string): DriveUrlValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'INVALID_URL',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'INVALID_URL',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'UNSAFE_SCHEME',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'EMBEDDED_CREDENTIALS',
    };
  }

  if (parsed.port) {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'UNSUPPORTED_PORT',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'drive.google.com') {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'UNSUPPORTED_HOST',
    };
  }

  const match = FOLDER_PATH_REGEX.exec(parsed.pathname);
  if (!match) {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'NOT_A_FOLDER_URL',
    };
  }

  const userIndex = match[1];
  const folderId = match[2];
  if (!folderId || !FOLDER_ID_REGEX.test(folderId)) {
    return {
      valid: false,
      normalizedUrl: null,
      folderId: null,
      errorCode: 'INVALID_FOLDER_ID',
    };
  }

  const cleanParams = new URLSearchParams();
  for (const [k, v] of parsed.searchParams.entries()) {
    const lowerKey = k.toLowerCase();
    if (ALLOWED_QUERY_KEYS.has(lowerKey) && v.trim() && v.length <= 128) {
      cleanParams.set(lowerKey, v.trim());
    }
  }

  const canonicalPath = userIndex
    ? `/drive/u/${userIndex}/folders/${folderId}`
    : `/drive/folders/${folderId}`;
  const querySuffix = cleanParams.toString();
  const normalizedUrl = `https://drive.google.com${canonicalPath}${
    querySuffix ? `?${querySuffix}` : ''
  }`;

  return {
    valid: true,
    normalizedUrl,
    folderId,
    errorCode: null,
  };
}

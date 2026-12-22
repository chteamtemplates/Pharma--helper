export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.activity',
  'https://www.googleapis.com/auth/drive.activity.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.apps.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/drive.meet.readonly',
  'https://www.googleapis.com/auth/drive.metadata',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/drive.photos.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.scripts',
] as const;

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const DRIVE_DOC_MIME = 'application/vnd.google-apps.document';
export const DRIVE_SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
export const DRIVE_SLIDE_MIME = 'application/vnd.google-apps.presentation';

export type DriveViewSection = 'my-drive' | 'starred' | 'shared' | 'trash';
export type DriveTypeFilter = 'all' | 'folder' | 'pdf' | 'workspace' | 'text';

export interface DriveListQueryOptions {
  section: DriveViewSection;
  folderId?: string;
  searchText?: string;
  typeFilter?: DriveTypeFilter;
}

export interface DriveFileRecord {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  starred?: boolean;
  trashed?: boolean;
  parents?: string[];
  webViewLink?: string;
  owners?: Array<{
    displayName?: string;
    emailAddress?: string;
  }>;
}

export function escapeDriveQueryTerm(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

export function sanitizeFolderId(folderId?: string): string {
  const trimmed = (folderId ?? 'root').trim();
  if (!trimmed || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return 'root';
  }
  return trimmed;
}

export function buildDriveListQuery(options: DriveListQueryOptions): string {
  const clauses: string[] = [];
  const trimmedSearch = (options.searchText ?? '').trim();

  if (options.section === 'trash') {
    clauses.push('trashed = true');
  } else {
    clauses.push('trashed = false');

    if (options.section === 'starred') {
      clauses.push('starred = true');
    } else if (options.section === 'shared') {
      clauses.push('sharedWithMe = true');
    } else if (!trimmedSearch) {
      const safeFolderId = sanitizeFolderId(options.folderId);
      clauses.push(`'${safeFolderId}' in parents`);
    }
  }

  if (trimmedSearch) {
    const escaped = escapeDriveQueryTerm(trimmedSearch);
    clauses.push(`name contains '${escaped}'`);
  }

  switch (options.typeFilter) {
    case 'folder':
      clauses.push(`mimeType = '${DRIVE_FOLDER_MIME}'`);
      break;
    case 'pdf':
      clauses.push("mimeType = 'application/pdf'");
      break;
    case 'workspace':
      clauses.push(
        `(mimeType = '${DRIVE_DOC_MIME}' or mimeType = '${DRIVE_SHEET_MIME}' or mimeType = '${DRIVE_SLIDE_MIME}')`
      );
      break;
    case 'text':
      clauses.push("(mimeType = 'text/plain' or mimeType = 'text/markdown' or mimeType = 'text/csv' or mimeType = 'application/json')");
      break;
    default:
      break;
  }

  return clauses.join(' and ');
}

export type DriveFileCategory =
  | 'folder'
  | 'pdf'
  | 'doc'
  | 'sheet'
  | 'slide'
  | 'text'
  | 'image'
  | 'other';

export function classifyDriveMimeType(mimeType: string): DriveFileCategory {
  if (mimeType === DRIVE_FOLDER_MIME) return 'folder';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === DRIVE_DOC_MIME) return 'doc';
  if (mimeType === DRIVE_SHEET_MIME) return 'sheet';
  if (mimeType === DRIVE_SLIDE_MIME) return 'slide';
  if (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    mimeType === 'application/xml'
  ) {
    return 'text';
  }
  if (mimeType.startsWith('image/')) return 'image';
  return 'other';
}

export function isDriveTextReadable(mimeType: string): boolean {
  const cat = classifyDriveMimeType(mimeType);
  return cat === 'text' || cat === 'doc' || cat === 'sheet' || cat === 'slide';
}

export function isDriveTextEditable(mimeType: string): boolean {
  return (
    mimeType === 'text/plain' ||
    mimeType === 'text/markdown' ||
    mimeType === 'text/csv' ||
    mimeType === 'application/json'
  );
}

export function getWorkspaceExportMime(
  mimeType: string,
  purpose: 'preview' | 'download'
): { exportMime: string; extension: string } | null {
  if (mimeType === DRIVE_DOC_MIME) {
    return purpose === 'preview'
      ? { exportMime: 'text/plain', extension: '.txt' }
      : { exportMime: 'application/pdf', extension: '.pdf' };
  }
  if (mimeType === DRIVE_SHEET_MIME) {
    return { exportMime: 'text/csv', extension: '.csv' };
  }
  if (mimeType === DRIVE_SLIDE_MIME) {
    return purpose === 'preview'
      ? { exportMime: 'text/plain', extension: '.txt' }
      : { exportMime: 'application/pdf', extension: '.pdf' };
  }
  return null;
}

export function formatDriveBytes(
  rawBytes: string | number | undefined,
  locale: 'fr' | 'ar' | 'en' = 'fr'
): string {
  if (rawBytes === undefined || rawBytes === null || rawBytes === '') {
    return '—';
  }
  const value = typeof rawBytes === 'number' ? rawBytes : Number(rawBytes);
  if (!Number.isFinite(value) || value < 0) return '—';

  const unitsFr = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const unitsAr = ['بايت', 'ك.ب', 'م.ب', 'ج.ب', 'ت.ب'];
  const unitsEn = ['B', 'KB', 'MB', 'GB', 'TB'];
  const units = locale === 'ar' ? unitsAr : locale === 'en' ? unitsEn : unitsFr;

  if (value === 0) return `0 ${units[0]}`;
  const exp = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const scaled = value / 1024 ** exp;
  const formatted = exp === 0 ? String(Math.round(scaled)) : scaled.toFixed(scaled >= 10 ? 1 : 2);
  return `${formatted} ${units[exp]}`;
}

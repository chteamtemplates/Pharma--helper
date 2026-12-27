import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  buildDriveListQuery,
  DRIVE_FOLDER_MIME,
  getWorkspaceExportMime,
  GOOGLE_DRIVE_SCOPES,
  type DriveFileRecord,
  type DriveListQueryOptions,
} from './googleDriveHelpers';

export { GOOGLE_DRIVE_SCOPES };

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_DRIVE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

// Strict in-memory token cache — never stored in localStorage or sessionStorage.
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export class DriveApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

export interface DriveQuotaInfo {
  user?: {
    displayName?: string;
    emailAddress?: string;
    photoLink?: string;
  };
  storageQuota?: {
    limit?: string;
    usage?: string;
    usageInDrive?: string;
    usageInDriveTrash?: string;
  };
}

export interface DriveActivityItem {
  timestamp: string;
  actionType: string;
  actorName: string;
  targetTitle: string;
}

export function initGoogleDriveAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
}

export async function googleDriveSignIn(): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to obtain Google Drive access token.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export async function googleDriveSignOut(): Promise<void> {
  await auth.signOut();
  cachedAccessToken = null;
}

async function driveFetchJson<T>(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 401) {
    cachedAccessToken = null;
    throw new DriveApiError('Google Drive session expired. Please sign in again.', 401);
  }

  if (!res.ok) {
    let message = `Google Drive request failed (${res.status})`;
    try {
      const payload = (await res.json()) as { error?: { message?: string } };
      if (payload?.error?.message) {
        message = payload.error.message;
      }
    } catch {
      // Ignore parse errors
    }
    throw new DriveApiError(message, res.status);
  }

  if (res.status === 204) {
    return {} as T;
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new DriveApiError('Unexpected non-JSON response from Google Drive.', res.status);
  }
}

export async function getDriveAbout(accessToken: string): Promise<DriveQuotaInfo> {
  const fields = encodeURIComponent(
    'user(displayName,emailAddress,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)'
  );
  return driveFetchJson<DriveQuotaInfo>(
    `https://www.googleapis.com/drive/v3/about?fields=${fields}`,
    accessToken
  );
}

export async function listDriveFiles(
  accessToken: string,
  options: DriveListQueryOptions & { pageToken?: string; pageSize?: number }
): Promise<{ files: DriveFileRecord[]; nextPageToken?: string }> {
  const q = buildDriveListQuery(options);
  const params = new URLSearchParams({
    q,
    pageSize: String(options.pageSize ?? 40),
    orderBy: 'folder,modifiedTime desc',
    fields:
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,starred,trashed,parents,webViewLink,owners(displayName,emailAddress))',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (options.pageToken) {
    params.set('pageToken', options.pageToken);
  }

  return driveFetchJson<{ files: DriveFileRecord[]; nextPageToken?: string }>(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    accessToken
  );
}

export async function createDriveFolder(
  accessToken: string,
  name: string,
  parentId = 'root'
): Promise<DriveFileRecord> {
  return driveFetchJson<DriveFileRecord>(
    'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,size,modifiedTime,starred,trashed,parents,webViewLink',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name.trim(),
        mimeType: DRIVE_FOLDER_MIME,
        parents: parentId && parentId !== 'root' ? [parentId] : undefined,
      }),
    }
  );
}

export async function uploadDriveFile(
  accessToken: string,
  file: Blob,
  metadata: { name: string; mimeType: string; parentId?: string }
): Promise<DriveFileRecord> {
  const form = new FormData();
  const driveMetadata = {
    name: metadata.name.trim(),
    mimeType: metadata.mimeType || 'application/octet-stream',
    parents: metadata.parentId && metadata.parentId !== 'root' ? [metadata.parentId] : undefined,
  };
  form.append(
    'metadata',
    new Blob([JSON.stringify(driveMetadata)], { type: 'application/json' })
  );
  form.append('file', file, metadata.name);

  return driveFetchJson<DriveFileRecord>(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,starred,trashed,parents,webViewLink',
    accessToken,
    {
      method: 'POST',
      body: form,
    }
  );
}

export async function readDriveFileText(
  accessToken: string,
  file: Pick<DriveFileRecord, 'id' | 'mimeType'>
): Promise<string> {
  const exportConfig = getWorkspaceExportMime(file.mimeType, 'preview');
  const url = exportConfig
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(exportConfig.exportMime)}`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (res.status === 401) {
    cachedAccessToken = null;
    throw new DriveApiError('Google Drive session expired. Please sign in again.', 401);
  }
  if (!res.ok) {
    throw new DriveApiError(`Unable to read file (${res.status})`, res.status);
  }
  return await res.text();
}

export async function downloadDriveFile(
  accessToken: string,
  file: Pick<DriveFileRecord, 'id' | 'name' | 'mimeType'>
): Promise<void> {
  const exportConfig = getWorkspaceExportMime(file.mimeType, 'download');
  const url = exportConfig
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(exportConfig.exportMime)}`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new DriveApiError('Google Drive session expired. Please sign in again.', 401);
  }
  if (!res.ok) {
    throw new DriveApiError(`Download failed (${res.status})`, res.status);
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const fileName =
    exportConfig && !file.name.toLowerCase().endsWith(exportConfig.extension)
      ? `${file.name}${exportConfig.extension}`
      : file.name;
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export async function updateDriveFileMetadata(
  accessToken: string,
  fileId: string,
  patch: { name?: string; trashed?: boolean; starred?: boolean }
): Promise<DriveFileRecord> {
  return driveFetchJson<DriveFileRecord>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,starred,trashed,parents,webViewLink`,
    accessToken,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }
  );
}

export async function updateDriveFileContent(
  accessToken: string,
  fileId: string,
  content: string,
  mimeType = 'text/plain'
): Promise<DriveFileRecord> {
  return driveFetchJson<DriveFileRecord>(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,mimeType,size,modifiedTime,starred,trashed,parents,webViewLink`,
    accessToken,
    {
      method: 'PATCH',
      headers: { 'Content-Type': mimeType },
      body: content,
    }
  );
}

export async function deleteDriveFilePermanently(
  accessToken: string,
  fileId: string
): Promise<void> {
  await driveFetchJson<Record<string, never>>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    accessToken,
    {
      method: 'DELETE',
    }
  );
}

export async function listRecentDriveActivity(
  accessToken: string,
  pageSize = 12
): Promise<{ items: DriveActivityItem[]; fallbackUsed: boolean }> {
  try {
    const response = await driveFetchJson<{
      activities?: Array<{
        timestamp?: string;
        primaryActionDetail?: Record<string, unknown>;
        actors?: Array<{ user?: { knownUser?: { personName?: string } } }>;
        targets?: Array<{ driveItem?: { title?: string } }>;
      }>;
    }>('https://driveactivity.googleapis.com/v2/activity:query', accessToken, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageSize }),
    });

    const items: DriveActivityItem[] = (response.activities ?? []).map((act) => {
      const actionKey = act.primaryActionDetail
        ? Object.keys(act.primaryActionDetail)[0] ?? 'activity'
        : 'activity';
      return {
        timestamp: act.timestamp ?? '',
        actionType: actionKey,
        actorName: act.actors?.[0]?.user?.knownUser?.personName ?? 'Drive user',
        targetTitle: act.targets?.[0]?.driveItem?.title ?? '—',
      };
    });
    return { items, fallbackUsed: false };
  } catch (err) {
    if (err instanceof DriveApiError && err.status === 401) {
      throw err;
    }
    // Fallback to recent modified Drive files when Drive Activity API is unavailable
    const recent = await driveFetchJson<{ files: DriveFileRecord[] }>(
      `https://www.googleapis.com/drive/v3/files?pageSize=${pageSize}&orderBy=modifiedTime%20desc&q=trashed%20%3D%20false&fields=files(id,name,modifiedTime,owners(displayName))`,
      accessToken
    );
    return {
      fallbackUsed: true,
      items: (recent.files ?? []).map((file) => ({
        timestamp: file.modifiedTime ?? '',
        actionType: 'modified',
        actorName: file.owners?.[0]?.displayName ?? 'Google Drive',
        targetTitle: file.name,
      })),
    };
  }
}

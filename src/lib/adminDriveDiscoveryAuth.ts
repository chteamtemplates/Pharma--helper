import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  type UserCredential,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  ADMIN_DRIVE_READONLY_SCOPE,
  adminDriveTokenManager,
  type AdminDriveGoogleAccount,
  type AdminDriveTokenSnapshot,
} from './adminDriveTokenManager';

export { ADMIN_DRIVE_READONLY_SCOPE };
export type { AdminDriveGoogleAccount, AdminDriveTokenSnapshot };

export class AdminDriveAuthError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'POPUP_CLOSED'
      | 'POPUP_BLOCKED'
      | 'UNAUTHORIZED_DOMAIN'
      | 'OAUTH_DISABLED'
      | 'TOKEN_MISSING'
      | 'UNKNOWN'
  ) {
    super(message);
    this.name = 'AdminDriveAuthError';
  }
}

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const readOnlyDriveProvider = new GoogleAuthProvider();
readOnlyDriveProvider.addScope(ADMIN_DRIVE_READONLY_SCOPE);
readOnlyDriveProvider.setCustomParameters({
  prompt: 'consent select_account',
  include_granted_scopes: 'false',
});

function extractOAuthExpiresInSeconds(result: UserCredential): number | null {
  const internal = result as unknown as {
    _tokenResponse?: {
      oauthExpireIn?: unknown;
      expiresIn?: unknown;
    };
  };
  const raw = internal?._tokenResponse?.oauthExpireIn ?? internal?._tokenResponse?.expiresIn;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === 'string') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

export function subscribeAdminDriveAuth(listener: () => void): () => void {
  return adminDriveTokenManager.subscribe(listener);
}

export function getAdminDriveTokenSnapshot(): AdminDriveTokenSnapshot {
  return adminDriveTokenManager.getSnapshot();
}

export function getAdminDriveToken(): string | null {
  return adminDriveTokenManager.getValidAccessToken();
}

export function getConnectedAdminGoogleAccount(): AdminDriveGoogleAccount | null {
  return adminDriveTokenManager.getSnapshot().account;
}

export function checkAdminDriveTokenExpiry(): AdminDriveTokenSnapshot {
  return adminDriveTokenManager.checkExpiry();
}

export function clearAdminDriveTokenOnExpiry(): void {
  adminDriveTokenManager.markExpired();
}

export function updateConnectedAdminGoogleEmail(email: string | null | undefined): void {
  adminDriveTokenManager.updateAccountEmail(email);
}

export async function connectAdminGoogleDrive(): Promise<{
  accessToken: string;
  account: AdminDriveGoogleAccount;
  snapshot: AdminDriveTokenSnapshot;
}> {
  try {
    const result = await signInWithPopup(auth, readOnlyDriveProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new AdminDriveAuthError(
        'Google sign-in completed, but no read-only Drive access token was returned.',
        'TOKEN_MISSING'
      );
    }

    const account: AdminDriveGoogleAccount = {
      email: result.user.email ?? null,
      displayName: result.user.displayName ?? null,
      photoURL: result.user.photoURL ?? null,
    };

    const expiresInSeconds = extractOAuthExpiresInSeconds(result);
    const snapshot = adminDriveTokenManager.setToken({
      accessToken: credential.accessToken,
      account,
      scope: ADMIN_DRIVE_READONLY_SCOPE,
      expiresInSeconds,
    });

    const accessToken = adminDriveTokenManager.getValidAccessToken();
    if (!accessToken) {
      throw new AdminDriveAuthError(
        'Acquired Google Drive access token is missing or already expired.',
        'TOKEN_MISSING'
      );
    }

    return {
      accessToken,
      account,
      snapshot,
    };
  } catch (err: unknown) {
    if (err instanceof AdminDriveAuthError) {
      throw err;
    }
    const firebaseCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    const message =
      err instanceof Error ? err.message : 'Unable to connect Google Drive account.';

    if (
      firebaseCode === 'auth/popup-closed-by-user' ||
      firebaseCode === 'auth/cancelled-popup-request'
    ) {
      throw new AdminDriveAuthError(
        'Google authorization popup was closed before completing.',
        'POPUP_CLOSED'
      );
    }
    if (firebaseCode === 'auth/popup-blocked') {
      throw new AdminDriveAuthError(
        'The browser blocked the Google authorization popup. Allow popups for this preview origin and retry.',
        'POPUP_BLOCKED'
      );
    }
    if (firebaseCode === 'auth/unauthorized-domain') {
      throw new AdminDriveAuthError(
        `This preview domain (${typeof window !== 'undefined' ? window.location.hostname : 'unknown'}) is not yet listed in Firebase Auth Authorized Domains.`,
        'UNAUTHORIZED_DOMAIN'
      );
    }
    if (firebaseCode === 'auth/operation-not-allowed') {
      throw new AdminDriveAuthError(
        'Google sign-in provider is not enabled in Firebase Authentication.',
        'OAUTH_DISABLED'
      );
    }

    throw new AdminDriveAuthError(message, 'UNKNOWN');
  }
}

export async function disconnectAdminGoogleDrive(): Promise<void> {
  adminDriveTokenManager.disconnect();
  try {
    await auth.signOut();
  } catch {
    // Token and account metadata are already cleared in memory
  }
}

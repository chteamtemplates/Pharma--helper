export const ADMIN_DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly' as const;
export const DEFAULT_GOOGLE_OAUTH_TTL_SECONDS = 3600;
export const TOKEN_EXPIRY_SKEW_MS = 10_000;

export interface AdminDriveGoogleAccount {
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

export type AdminDriveTokenStatus = 'disconnected' | 'connected' | 'expired';

export interface AdminDriveTokenSnapshot {
  status: AdminDriveTokenStatus;
  hasToken: boolean;
  isExpired: boolean;
  account: AdminDriveGoogleAccount | null;
  scope: string | null;
  issuedAt: number | null;
  expiresAt: number | null;
  remainingSeconds: number;
}

interface StoredTokenEntry {
  accessToken: string | null;
  account: AdminDriveGoogleAccount | null;
  scope: string | null;
  issuedAt: number | null;
  expiresAt: number | null;
  status: AdminDriveTokenStatus;
}

export interface SetAdminDriveTokenInput {
  accessToken: string;
  account: AdminDriveGoogleAccount;
  scope?: string;
  expiresInSeconds?: number | null;
}

export interface AdminDriveTokenManager {
  setToken: (input: SetAdminDriveTokenInput) => AdminDriveTokenSnapshot;
  getValidAccessToken: () => string | null;
  getSnapshot: () => AdminDriveTokenSnapshot;
  checkExpiry: () => AdminDriveTokenSnapshot;
  markExpired: (googleErrorDetail?: string | null) => AdminDriveTokenSnapshot;
  updateAccountEmail: (email: string | null | undefined) => void;
  disconnect: () => AdminDriveTokenSnapshot;
  subscribe: (listener: () => void) => () => void;
}

export function createAdminDriveTokenManager(options?: {
  nowProvider?: () => number;
}): AdminDriveTokenManager {
  const nowProvider = options?.nowProvider ?? (() => Date.now());
  const listeners = new Set<() => void>();

  // Strict in-memory storage ONLY: never persisted to localStorage, sessionStorage, cookies, DB, or logs.
  let entry: StoredTokenEntry = {
    accessToken: null,
    account: null,
    scope: null,
    issuedAt: null,
    expiresAt: null,
    status: 'disconnected',
  };

  let cachedSnapshot: AdminDriveTokenSnapshot = {
    status: 'disconnected',
    hasToken: false,
    isExpired: false,
    account: null,
    scope: null,
    issuedAt: null,
    expiresAt: null,
    remainingSeconds: 0,
  };

  function buildSnapshot(now: number): AdminDriveTokenSnapshot {
    const isNotExpired =
      entry.expiresAt === null || now < entry.expiresAt - TOKEN_EXPIRY_SKEW_MS;
    const isValidConnected =
      entry.status === 'connected' && Boolean(entry.accessToken) && isNotExpired;
    const remainingSeconds =
      isValidConnected && entry.expiresAt !== null
        ? Math.max(0, Math.floor((entry.expiresAt - now) / 1000))
        : 0;

    return {
      status: isValidConnected
        ? 'connected'
        : entry.status === 'connected' && !isNotExpired
          ? 'expired'
          : entry.status,
      hasToken: isValidConnected,
      isExpired:
        entry.status === 'expired' || (entry.status === 'connected' && !isNotExpired),
      account: entry.account,
      scope: entry.scope,
      issuedAt: entry.issuedAt,
      expiresAt: entry.expiresAt,
      remainingSeconds,
    };
  }

  function refreshSnapshot(now: number): void {
    cachedSnapshot = buildSnapshot(now);
  }

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function reconcileExpiryInternal(now: number): boolean {
    if (
      entry.status === 'connected' &&
      entry.expiresAt !== null &&
      now >= entry.expiresAt - TOKEN_EXPIRY_SKEW_MS
    ) {
      entry = {
        ...entry,
        accessToken: null,
        status: 'expired',
      };
      refreshSnapshot(now);
      return true;
    }
    return false;
  }

  function setToken(input: SetAdminDriveTokenInput): AdminDriveTokenSnapshot {
    const trimmed = input.accessToken.trim().replace(/^Bearer\s+/i, '').trim();
    if (trimmed.length < 16 || trimmed.length > 4096 || /[\r\n]/.test(trimmed)) {
      throw new Error('Cannot store an empty or invalid Google Drive OAuth access token.');
    }
    const now = nowProvider();
    const rawTtl = input.expiresInSeconds;
    const ttlSeconds =
      typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl > 0
        ? Math.floor(rawTtl)
        : DEFAULT_GOOGLE_OAUTH_TTL_SECONDS;

    entry = {
      accessToken: trimmed,
      account: {
        email: input.account.email ?? null,
        displayName: input.account.displayName ?? null,
        photoURL: input.account.photoURL ?? null,
      },
      scope: input.scope ?? ADMIN_DRIVE_READONLY_SCOPE,
      issuedAt: now,
      expiresAt: now + ttlSeconds * 1000,
      status: 'connected',
    };
    refreshSnapshot(now);
    notify();
    return cachedSnapshot;
  }

  function checkExpiry(): AdminDriveTokenSnapshot {
    const now = nowProvider();
    const transitioned = reconcileExpiryInternal(now);
    if (transitioned) {
      notify();
    }
    return cachedSnapshot;
  }

  function getValidAccessToken(): string | null {
    const now = nowProvider();
    const transitioned = reconcileExpiryInternal(now);
    if (transitioned) {
      notify();
      return null;
    }
    if (entry.status !== 'connected' || !entry.accessToken) {
      return null;
    }
    return entry.accessToken;
  }

  function getSnapshot(): AdminDriveTokenSnapshot {
    return cachedSnapshot;
  }

  function markExpired(): AdminDriveTokenSnapshot {
    const now = nowProvider();
    if (entry.status === 'disconnected' && !entry.account) {
      return cachedSnapshot;
    }
    entry = {
      ...entry,
      accessToken: null,
      status: 'expired',
    };
    refreshSnapshot(now);
    notify();
    return cachedSnapshot;
  }

  function updateAccountEmail(email: string | null | undefined): void {
    const normalized = email?.trim() || null;
    if (!normalized || !entry.account || entry.account.email === normalized) {
      return;
    }
    entry = {
      ...entry,
      account: {
        ...entry.account,
        email: normalized,
      },
    };
    refreshSnapshot(nowProvider());
    notify();
  }

  function disconnect(): AdminDriveTokenSnapshot {
    const now = nowProvider();
    entry = {
      accessToken: null,
      account: null,
      scope: null,
      issuedAt: null,
      expiresAt: null,
      status: 'disconnected',
    };
    refreshSnapshot(now);
    notify();
    return cachedSnapshot;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    setToken,
    getValidAccessToken,
    getSnapshot,
    checkExpiry,
    markExpired,
    updateAccountEmail,
    disconnect,
    subscribe,
  };
}

const GLOBAL_TOKEN_MANAGER_KEY = '__PHARMA_HELPER_ADMIN_DRIVE_TOKEN_MANAGER__';

function resolveSharedAdminDriveTokenManager(): AdminDriveTokenManager {
  const g = globalThis as Record<string, unknown>;
  const existing = g[GLOBAL_TOKEN_MANAGER_KEY] as AdminDriveTokenManager | undefined;
  if (existing && typeof existing.getValidAccessToken === 'function') {
    return existing;
  }
  const created = createAdminDriveTokenManager();
  g[GLOBAL_TOKEN_MANAGER_KEY] = created;
  return created;
}

export const adminDriveTokenManager = resolveSharedAdminDriveTokenManager();

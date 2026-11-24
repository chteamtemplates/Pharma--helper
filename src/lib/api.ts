export interface ApiUser {
  id: string;
  username: string;
  email: string | null;
  fullName: string;
  role: 'student' | 'moderator' | 'admin';
  permissions: string[];
  studyYear: number;
  universityId: string | null;
  preferredLocale: 'fr' | 'ar';
  preferredTheme: 'light' | 'dark' | 'system';
  isActive: boolean;
  createdAt: string;
}

export interface UniversityItem {
  id: string;
  code: string;
  nameFr: string;
  nameAr: string;
  city: string;
}

export interface ChapterItem {
  id: string;
  moduleId: string;
  slug: string;
  titleFr: string;
  titleAr: string;
  summaryFr: string;
  summaryAr: string;
  sortOrder: number;
  isDemoSeed: boolean;
  isActive: boolean;
}

export interface ModuleItem {
  id: string;
  code: string;
  studyYear: number;
  semester: number;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficient: number;
  sortOrder: number;
  isDemoSeed: boolean;
  isActive: boolean;
  chapters: ChapterItem[];
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadataJson: string;
  createdAt: string;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};

  if (!res.ok) {
    throw new ApiClientError(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
      res.status,
      typeof data.code === 'string' ? data.code : undefined
    );
  }

  return data as T;
}

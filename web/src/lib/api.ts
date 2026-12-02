export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId: string,
    public details?: any
  ) {
    super(message);
  }
}

export interface SessionUser {
  id: string;
  orgId: string;
  role: 'sales_rep' | 'sales_manager' | 'marketing_user' | 'support_user' | 'crm_admin';
  teamId: string | null;
  teamIds?: string[];
  managedTeamIds?: string[];
  email: string;
  fullName: string;
  orgName?: string;
  orgSlug?: string;
}

// JWT access token is stored strictly IN MEMORY ONLY (never localStorage or sessionStorage).
// Refresh tokens live solely inside an httpOnly; SameSite=Strict cookie managed by /api/v1/auth.
let memoryAccessToken: string | null = null;
let memoryUser: SessionUser | null = null;

export function getInMemoryAuth(): { token: string | null; user: SessionUser | null } {
  return { token: memoryAccessToken, user: memoryUser };
}

export function setInMemoryAuth(token: string, user: SessionUser): void {
  memoryAccessToken = token;
  memoryUser = user;
}

export function clearInMemoryAuth(): void {
  memoryAccessToken = null;
  memoryUser = null;
}

export async function tryRefreshSession(): Promise<{ token: string; user: SessionUser } | null> {
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Refresh': '1',
      },
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      clearInMemoryAuth();
      return null;
    }
    const data = await res.json();
    if (data?.accessToken && data?.user) {
      setInMemoryAuth(data.accessToken, data.user);
      return { token: data.accessToken, user: data.user };
    }
    clearInMemoryAuth();
    return null;
  } catch {
    return null;
  }
}

export async function apiFetch<T = any>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (memoryAccessToken) headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (res.status === 401 && !retried && !path.startsWith('/auth/')) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      return apiFetch<T>(path, init, true);
    }
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (contentType.includes('application/json')) {
      const body = await res.json();
      const err = body?.error;
      throw new ApiError(
        res.status,
        err?.code || 'HTTP_ERROR',
        err?.message || `Request failed (${res.status})`,
        err?.requestId || res.headers.get('x-request-id') || 'unknown',
        err?.details
      );
    }
    throw new ApiError(res.status, 'HTTP_ERROR', `Request failed (${res.status})`, res.headers.get('x-request-id') || 'unknown');
  }

  if (contentType.includes('text/csv')) {
    return (await res.text()) as unknown as T;
  }
  return res.json();
}

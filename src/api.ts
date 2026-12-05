import { auth } from './firebase';
import { UserSession } from './types';

const STORAGE_KEY = 'appnest_user_session';

export function getStoredUser(): UserSession | null {
  try {
    if (auth.currentUser) {
      return {
        userId: auth.currentUser.uid,
        name: auth.currentUser.displayName || auth.currentUser.email?.split('@')[0] || 'Google User',
        email: auth.currentUser.email || '',
        photoUrl: auth.currentUser.photoURL || '',
      };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserSession;
    if (!parsed || !parsed.userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function setStoredUser(user: UserSession | null): void {
  try {
    if (!user) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
    }
  } catch {
    // ignore storage restriction
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const fbUser = auth.currentUser;
  if (fbUser) {
    try {
      const token = await fbUser.getIdToken();
      headers['Authorization'] = `Bearer ${token}`;
      headers['x-user-id'] = fbUser.uid;
      headers['x-user-name'] = fbUser.displayName || fbUser.email?.split('@')[0] || 'Google User';
      headers['x-user-email'] = fbUser.email || '';
      return headers;
    } catch {
      // fall back below
    }
  }
  const user = getStoredUser();
  if (!user) return headers;
  headers['x-user-id'] = user.userId;
  headers['x-user-name'] = user.name;
  headers['x-user-email'] = user.email;
  return headers;
}

async function handleResponse<T>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  let data: unknown = {};
  const looksLikeHtml = contentType.includes('text/html') || text.trimStart().startsWith('<');

  if (!looksLikeHtml) {
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
  }

  if (!res.ok || looksLikeHtml) {
    const serverMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : '';
    if (looksLikeHtml && res.status === 404) {
      throw new Error('সার্ভার API পাওয়া যায়নি (404)। অনুগ্রহ করে Full-stack Node সার্ভার থেকে অ্যাপটি চালান।');
    }
    throw new Error(serverMsg || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function apiGet<T>(url: string): Promise<T> {
  const headers = await authHeaders();
  const res = await fetch(url, {
    method: 'GET',
    headers,
  });
  return handleResponse<T>(res);
}

export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const headers = await authHeaders();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return handleResponse<T>(res);
}

export async function apiPut<T>(url: string, body: unknown): Promise<T> {
  const headers = await authHeaders();
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return handleResponse<T>(res);
}

export async function apiDelete<T>(url: string): Promise<T> {
  const headers = await authHeaders();
  const res = await fetch(url, {
    method: 'DELETE',
    headers,
  });
  return handleResponse<T>(res);
}

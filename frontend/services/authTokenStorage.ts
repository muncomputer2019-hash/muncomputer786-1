const AUTH_TOKEN_STORAGE_KEY = 'mun_auth_token_v1';

let inMemoryCsrfToken: string | null = null;
let inMemoryAuthToken: string | null = readStoredAuthToken();

function readStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setCsrfToken(token: string | null) {
  inMemoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  return inMemoryCsrfToken || readCsrfFromCookie();
}

export function setAuthToken(token: string | null) {
  inMemoryAuthToken = token;
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      window.sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failure in restricted contexts
  }
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken || readStoredAuthToken();
}

export function readCsrfFromCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)mun_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function resolveApiUrl(path: string): string {
  const configuredBase = (import.meta.env?.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!configuredBase || configuredBase === '/api') {
    return path;
  }
  if (configuredBase.endsWith('/api') && path.startsWith('/api/')) {
    return `${configuredBase}${path.slice(4)}`;
  }
  return `${configuredBase}${path}`;
}

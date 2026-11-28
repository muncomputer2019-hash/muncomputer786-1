import type { User } from 'firebase/auth';
import type { ApiResponseEnvelope, UserProfile } from '../modules/types';
import {
  resolveApiUrl,
  setAuthToken,
  setCsrfToken,
} from './authTokenStorage';
import { auth } from './firebase';

export interface ExpressSessionBridgePayload {
  user: Omit<UserProfile, 'avatarInitials'> & { avatarInitials?: string };
  permissions: Record<string, boolean>;
  csrfToken: string;
  accessToken: string;
  session?: {
    id: string;
    expiresAt: string;
    maxAllowedExpiresAt?: string;
    rememberMe?: boolean;
    rememberMeMaxMinutes?: number;
    reauthenticated?: boolean;
  };
}

export interface BridgedExpressSession {
  user: UserProfile;
  permissions: Record<string, boolean>;
  csrfToken: string;
  accessToken: string;
  session: {
    id: string;
    expiresAt: string;
    rememberMe: boolean;
  };
}

export class FirebaseSessionBridgeError extends Error {
  public readonly status?: number;
  public readonly code: string;

  constructor(
    message: string,
    details: {
      status?: number;
      code?: string;
    } = {}
  ) {
    super(message);
    this.name = 'FirebaseSessionBridgeError';
    this.status = details.status;
    this.code = details.code || 'firebase_session_bridge_error';
  }
}

export interface FirebaseUserTokenSource {
  uid?: string;
  isAnonymous?: boolean;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

function buildAvatarInitials(fullName: string): string {
  const initials = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return initials || 'MC';
}

export async function exchangeFirebaseIdTokenForExpressSession(options: {
  firebaseUser?: FirebaseUserTokenSource | User | null;
  rememberMe?: boolean;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<BridgedExpressSession> {
  const fbUser = options.firebaseUser ?? (auth?.currentUser ?? null);
  if (!fbUser || fbUser.isAnonymous) {
    throw new FirebaseSessionBridgeError(
      'Active non-anonymous Firebase authentication is required to create an ERP backend session.',
      { status: 401, code: 'unauthenticated' }
    );
  }

  let firebaseIdToken = '';
  try {
    firebaseIdToken = String(await fbUser.getIdToken(Boolean(options.forceRefresh))).trim();
  } catch (err) {
    throw new FirebaseSessionBridgeError(
      err instanceof Error && err.message
        ? `Unable to obtain Firebase ID token: ${err.message}`
        : 'Unable to obtain Firebase ID token.',
      { status: 401, code: 'firebase_id_token_error' }
    );
  }

  if (!firebaseIdToken) {
    throw new FirebaseSessionBridgeError(
      'Firebase ID token was empty; cannot establish backend ERP session.',
      { status: 401, code: 'empty_firebase_id_token' }
    );
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const targetUrl = resolveApiUrl('/api/auth/firebase-session');
  let response: Response;
  try {
    response = await fetchFn(targetUrl, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        firebaseIdToken,
        rememberMe: Boolean(options.rememberMe),
      }),
    });
  } catch (err) {
    throw new FirebaseSessionBridgeError(
      err instanceof Error && err.message
        ? `Failed to reach backend session bridge (/api/auth/firebase-session): ${err.message}`
        : 'Failed to reach backend session bridge (/api/auth/firebase-session).',
      { code: 'network_error' }
    );
  }

  let payload: ApiResponseEnvelope<ExpressSessionBridgePayload> | null = null;
  try {
    payload = (await response.json()) as ApiResponseEnvelope<ExpressSessionBridgePayload>;
  } catch {
    throw new FirebaseSessionBridgeError(
      `Backend session bridge returned invalid JSON (HTTP ${response.status}).`,
      { status: response.status, code: 'invalid_json' }
    );
  }

  if (!response.ok || !payload?.success) {
    const nestedErr = (payload as unknown as { error?: { message?: string; code?: string } })?.error;
    const message =
      payload?.message ||
      nestedErr?.message ||
      `Backend session bridge rejected Firebase login (HTTP ${response.status}).`;
    throw new FirebaseSessionBridgeError(message, {
      status: response.status,
      code: nestedErr?.code || `http_${response.status}`,
    });
  }

  const data = payload.data;
  if (
    !data ||
    !data.user ||
    !data.user.userId ||
    typeof data.accessToken !== 'string' ||
    !data.accessToken.trim() ||
    typeof data.csrfToken !== 'string' ||
    !data.csrfToken.trim()
  ) {
    throw new FirebaseSessionBridgeError(
      'Backend session bridge response was missing required user or session tokens.',
      { status: response.status || 500, code: 'invalid_bridge_payload' }
    );
  }

  setAuthToken(data.accessToken);
  setCsrfToken(data.csrfToken);

  const normalizedUser: UserProfile = {
    ...data.user,
    avatarInitials: data.user.avatarInitials || buildAvatarInitials(data.user.fullName),
    permissions: data.permissions ?? data.user.permissions ?? {},
  };

  return {
    user: normalizedUser,
    permissions: normalizedUser.permissions ?? {},
    csrfToken: data.csrfToken,
    accessToken: data.accessToken,
    session: {
      id: data.session?.id || `express_${normalizedUser.userId}`,
      expiresAt:
        data.session?.expiresAt ||
        new Date(Date.now() + (options.rememberMe ? 4 : 1) * 60 * 60 * 1000).toISOString(),
      rememberMe: Boolean(data.session?.rememberMe ?? options.rememberMe),
    },
  };
}

let inFlightRefresh: Promise<BridgedExpressSession> | null = null;

export async function refreshExpressSessionFromFirebaseAuth(options: {
  firebaseUser?: FirebaseUserTokenSource | User | null;
  forceRefresh?: boolean;
  rememberMe?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<BridgedExpressSession> {
  if (!options.firebaseUser && !options.fetchImpl && inFlightRefresh) {
    return inFlightRefresh;
  }

  const run = (async () => {
    const targetUser = options.firebaseUser ?? (auth?.currentUser ?? null);
    if (!targetUser || targetUser.isAnonymous) {
      setAuthToken(null);
      setCsrfToken(null);
      throw new FirebaseSessionBridgeError(
        'No active Firebase user available to refresh backend ERP session.',
        { status: 401, code: 'unauthenticated' }
      );
    }

    try {
      return await exchangeFirebaseIdTokenForExpressSession({
        firebaseUser: targetUser,
        rememberMe: options.rememberMe ?? true,
        forceRefresh: options.forceRefresh ?? true,
        fetchImpl: options.fetchImpl,
      });
    } catch (err) {
      if (
        err instanceof FirebaseSessionBridgeError &&
        (err.status === 401 || err.status === 403 || err.code === 'unauthenticated')
      ) {
        setAuthToken(null);
        setCsrfToken(null);
      }
      throw err;
    }
  })();

  if (!options.firebaseUser && !options.fetchImpl) {
    inFlightRefresh = run.finally(() => {
      inFlightRefresh = null;
    });
    return inFlightRefresh;
  }

  return run;
}

import { auth } from './firebase';
import { getAuthToken } from './securityApi';

export const API_SYNC_TOPICS = {
  customers: 'mun:customers-changed',
  applications: 'mun:applications-changed',
  payments: 'mun:payments-changed',
  expenses: 'mun:expenses-changed',
  refunds: 'mun:refunds-changed',
  dailyCash: 'mun:daily-cash-changed',
  invoices: 'mun:invoices-changed',
  receipts: 'mun:receipts-changed',
  deliveries: 'mun:deliveries-changed',
  income: 'mun:income-changed',
  attendance: 'mun:attendance-changed',
  products: 'mun:products-changed',
  employees: 'mun:employees-changed',
  payroll: 'mun:payroll-changed',
  feedbacks: 'mun:feedbacks-changed',
  notifications: 'mun:notifications-changed',
  services: 'mun:services-changed',
  masterSettings: 'mun:master-settings-changed',
  serviceRates: 'mun:service-rates-changed',
  branches: 'mun:branches-changed',
  counters: 'mun:counters-changed',
  settingsProposals: 'mun:settings-proposals-changed',
  uploadedDocuments: 'mun:uploaded-documents-changed',
  integrations: 'mun:integrations-changed',
  finance: 'mun:finance-changed',
  reports: 'mun:reports-changed',
  appointments: 'mun:appointments-changed',
  csc: 'mun:csc-changed',
  annapurna: 'mun:annapurna-changed',
  rewards: 'mun:rewards-changed',
  users: 'mun:users-changed',
} as const;

export function hasActiveApiSession(): boolean {
  if (getAuthToken()) return true;
  const fbUser = auth?.currentUser ?? null;
  return Boolean(fbUser && !fbUser.isAnonymous);
}

export function assertAuthenticatedApiSession(actionLabel = 'perform this operation'): void {
  if (!hasActiveApiSession()) {
    throw new Error(
      `[unauthenticated] Authentication session is required to ${actionLabel}. Please sign in.`
    );
  }
}

export function emitApiSyncTopic(topicOrTopics: string | string[], detail?: unknown): void {
  if (typeof window === 'undefined') return;
  const list = Array.isArray(topicOrTopics) ? topicOrTopics : [topicOrTopics];
  for (const topic of list) {
    if (!topic) continue;
    window.dispatchEvent(new CustomEvent(topic, { detail }));
  }
}

let sharedEventSource: EventSource | null = null;
let sharedEventSourceRefCount = 0;

function retainSseConnection(
  topics: string[],
  onSignal: () => void
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined' || !getAuthToken()) {
    return () => {};
  }
  sharedEventSourceRefCount += 1;
  if (!sharedEventSource) {
    try {
      const token = getAuthToken();
      const url = token
        ? `/api/events/stream?token=${encodeURIComponent(token)}`
        : '/api/events/stream';
      sharedEventSource = new EventSource(url, { withCredentials: true });
    } catch {
      sharedEventSource = null;
    }
  }
  const source = sharedEventSource;
  const handler = () => onSignal();
  if (source) {
    for (const topic of topics) {
      source.addEventListener(topic, handler);
    }
    source.addEventListener('runtime_updated', handler);
  }

  return () => {
    if (source) {
      for (const topic of topics) {
        source.removeEventListener(topic, handler);
      }
      source.removeEventListener('runtime_updated', handler);
    }
    sharedEventSourceRefCount = Math.max(0, sharedEventSourceRefCount - 1);
    if (sharedEventSourceRefCount === 0 && sharedEventSource) {
      try {
        sharedEventSource.close();
      } catch {
        // Ignore close error
      }
      sharedEventSource = null;
    }
  };
}

export interface SubscribeApiResourceOptions {
  pollIntervalMs?: number;
  immediate?: boolean;
}

/**
 * Replaces direct Firestore onSnapshot listeners with authenticated REST API fetch +
 * browser custom-event bus + SSE (/api/events/stream) + bounded polling.
 * Node-safe: returns a no-op unsubscribe cleanly outside browser contexts unless window exists.
 */
export function subscribeApiResource<T>(
  topicOrTopics: string | string[],
  fetcher: () => Promise<T>,
  onData: (data: T) => void,
  onError?: (err: unknown) => void,
  options?: SubscribeApiResourceOptions
): () => void {
  if (typeof window === 'undefined' || !hasActiveApiSession()) {
    return () => {};
  }

  const topics = Array.isArray(topicOrTopics) ? topicOrTopics : [topicOrTopics];
  const pollMs = Math.max(5_000, options?.pollIntervalMs ?? 15_000);
  let active = true;
  let inFlight = false;
  let pendingRefetch = false;

  const runFetch = async () => {
    if (!active || !hasActiveApiSession()) return;
    if (inFlight) {
      pendingRefetch = true;
      return;
    }
    inFlight = true;
    try {
      const result = await fetcher();
      if (active) {
        onData(result);
      }
    } catch (err) {
      if (active && onError) {
        onError(err);
      }
    } finally {
      inFlight = false;
      if (active && pendingRefetch) {
        pendingRefetch = false;
        void runFetch();
      }
    }
  };

  const handleEvent = () => {
    void runFetch();
  };

  for (const topic of topics) {
    window.addEventListener(topic, handleEvent);
  }
  window.addEventListener('mun:cloud-reconnected', handleEvent);

  const releaseSse = retainSseConnection(topics, handleEvent);
  const timer = window.setInterval(handleEvent, pollMs);

  if (options?.immediate !== false) {
    void runFetch();
  }

  return () => {
    active = false;
    window.clearInterval(timer);
    releaseSse();
    for (const topic of topics) {
      window.removeEventListener(topic, handleEvent);
    }
    window.removeEventListener('mun:cloud-reconnected', handleEvent);
  };
}

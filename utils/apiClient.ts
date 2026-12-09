import { Platform } from 'react-native';

let _authToken: string | null = null;

export function setApiAuthToken(token: string | null) {
  _authToken = token && token.trim() ? token.trim() : null;
}

export function getApiAuthToken(): string | null {
  return _authToken;
}

function getApiBaseOrigins(): string[] {
  const origins: string[] = [];
  const pushUnique = (origin?: string | null) => {
    if (!origin) return;
    const normalized = origin.replace(/\/$/, '');
    if (normalized && !origins.includes(normalized)) {
      origins.push(normalized);
    }
  };

  if (process.env.EXPO_PUBLIC_BACKEND_URL) {
    pushUnique(process.env.EXPO_PUBLIC_BACKEND_URL);
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const hostname = window.location.hostname;
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      pushUnique('http://localhost:4000');
      pushUnique(window.location.origin);
    } else {
      pushUnique(window.location.origin);
    }
  } else {
    pushUnique('http://localhost:4000');
  }

  return origins;
}

export interface ApiResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

function buildQueryString(
  query?: Record<string, string | number | undefined>
): string {
  if (!query) return '';
  const params = new URLSearchParams();
  Object.entries(query).forEach(([k, v]) => {
    if (v !== undefined && v !== null) {
      params.append(k, String(v));
    }
  });
  const str = params.toString();
  return str ? `?${str}` : '';
}

async function fetchJsonWithOrigins<T = any>(
  endpoint: string,
  options?: {
    method?: 'GET' | 'POST';
    query?: Record<string, string | number | undefined>;
    body?: Record<string, any>;
    localTimeoutMs?: number;
    remoteTimeoutMs?: number;
    unreachableMessage?: string;
  }
): Promise<ApiResult<T>> {
  const method = options?.method || (options?.body ? 'POST' : 'GET');
  const queryString = buildQueryString(options?.query);
  const origins = getApiBaseOrigins();

  for (const origin of origins) {
    const isLocalOrigin =
      origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1');
    const timeoutMs = isLocalOrigin
      ? options?.localTimeoutMs ?? 2500
      : options?.remoteTimeoutMs ?? 8000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (_authToken) {
        headers.Authorization = `Bearer ${_authToken}`;
      }

      const res = await fetch(`${origin}${endpoint}${queryString}`, {
        method,
        headers,
        body: options?.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        continue;
      }

      const json = await res.json();
      if (res.ok) {
        return { ok: true, status: res.status, data: json as T };
      }

      return {
        ok: false,
        status: res.status,
        data: json as T,
        error: json?.error || `Request failed (${res.status})`,
      };
    } catch {
      // Try next origin
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    ok: false,
    status: 0,
    error:
      options?.unreachableMessage ||
      'Unable to reach server. Please check your connection and try again.',
  };
}

/**
 * Calls the ExpressCart Backend API (`/api/catalog`, `/api/auth`, `/api/family`, `/api/orders`, `/api/health`).
 * Supports a dedicated deployed Backend URL via `EXPO_PUBLIC_BACKEND_URL`, same-origin Vercel `/api/*`,
 * or local dev server (`localhost:4000`), and cleanly falls back to offline cache inside store dead-zones.
 */
export async function callBackendApiWithResult<T = any>(
  endpoint: '/api/catalog' | '/api/auth' | '/api/family' | '/api/orders' | '/api/health' | '/api/floor-tasks',
  options?: {
    method?: 'GET' | 'POST';
    query?: Record<string, string | number | undefined>;
    body?: Record<string, any>;
    isOfflineDeadZone?: boolean;
  }
): Promise<ApiResult<T>> {
  if (options?.isOfflineDeadZone) {
    return {
      ok: false,
      status: 0,
      error: 'Offline mode is active. Connect to the network and try again.',
    };
  }

  return fetchJsonWithOrigins<T>(endpoint, {
    method: options?.method,
    query: options?.query,
    body: options?.body,
    localTimeoutMs: 5000,
    remoteTimeoutMs: 20000,
  });
}

export async function callBackendApi<T = any>(
  endpoint: '/api/catalog' | '/api/auth' | '/api/family' | '/api/orders' | '/api/health' | '/api/floor-tasks',
  options?: {
    method?: 'GET' | 'POST';
    query?: Record<string, string | number | undefined>;
    body?: Record<string, any>;
    isOfflineDeadZone?: boolean;
  }
): Promise<T | null> {
  if (options?.isOfflineDeadZone) {
    return null;
  }

  const res = await fetchJsonWithOrigins<T>(endpoint, {
    method: options?.method,
    query: options?.query,
    body: options?.body,
    localTimeoutMs: 2500,
    remoteTimeoutMs: 8000,
  });

  return res.ok && res.data !== undefined ? res.data : null;
}

export async function callAuthApi<T = any>(options?: {
  method?: 'GET' | 'POST';
  query?: Record<string, string | number | undefined>;
  body?: Record<string, any>;
}): Promise<ApiResult<T>> {
  return fetchJsonWithOrigins<T>('/api/auth', {
    method: options?.method,
    query: options?.query,
    body: options?.body,
    localTimeoutMs: 5000,
    remoteTimeoutMs: 10000,
    unreachableMessage: 'Unable to reach authentication server. Please try again.',
  });
}

export function buildRazorpayCheckoutPageUrl(params: {
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefillName: string;
  prefillContact: string;
  internalOrderId: string;
  redirectUri: string;
}): string {
  const origin = getApiBaseOrigins()[0] || 'http://localhost:4000';
  const query = new URLSearchParams({
    key_id: params.keyId,
    order_id: params.orderId,
    amount: String(params.amount),
    currency: params.currency,
    name: params.name,
    description: params.description,
    prefill_name: params.prefillName,
    prefill_contact: params.prefillContact,
    internal_order_id: params.internalOrderId,
    redirect_uri: params.redirectUri,
  });
  return `${origin}/api/checkout-page?${query.toString()}`;
}

export async function callRazorpayApi<T = any>(
  endpoint: '/api/create-order' | '/api/verify-payment' | `/api/order-status/${string}`,
  options?: {
    method?: 'GET' | 'POST';
    body?: Record<string, any>;
  }
): Promise<ApiResult<T>> {
  return fetchJsonWithOrigins<T>(endpoint, {
    method: options?.method,
    body: options?.body,
    localTimeoutMs: 5000,
    remoteTimeoutMs: 12000,
    unreachableMessage:
      'Unable to reach payment server. Please check your connection and try again.',
  });
}

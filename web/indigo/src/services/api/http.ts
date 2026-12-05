import { ConflictError, ServiceError, type ServiceErrorCode } from '../errors';
import type { MoveConflict } from '../../types';
import { t } from '../../i18n';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface HttpHooks {
  /** CSRF token of the current session, sent as `X-Lanova-CSRF` on mutating requests. */
  csrfToken?: () => string | null | undefined;
  /** Called on `401 { code: "unauthenticated" }` (session expired or revoked). */
  onUnauthenticated?: () => void;
}

interface ErrorBody {
  message?: string;
  code?: string;
  details?: string[];
  conflicts?: MoveConflict[];
  retryAfterSeconds?: number;
  permission?: string;
  requiredBytes?: number;
  availableBytes?: number;
  received?: number;
}

function statusCode(status: number, apiCode?: string): ServiceErrorCode {
  if (apiCode === 'not_implemented' || status === 501) return 'NOT_IMPLEMENTED';
  if (apiCode === 'unauthenticated' || apiCode === 'invalid_credentials' || status === 401) return 'UNAUTHENTICATED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 403) return 'FORBIDDEN';
  if (status === 409) return 'CONFLICT';
  if (status === 400) return 'INVALID';
  return 'UNKNOWN';
}

/**
 * JSON HTTP client for the Lanova REST API (docs/API.md). Same-origin cookies carry the
 * session; mutating requests add the CSRF header.
 */
export class HttpClient {
  private hooks: HttpHooks = {};
  constructor(private baseUrl: string) {}

  configure(hooks: HttpHooks) {
    this.hooks = { ...this.hooks, ...hooks };
  }

  async request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const csrf = MUTATING.has(method) ? this.hooks.csrfToken?.() : null;
    if (csrf) headers['X-Lanova-CSRF'] = csrf;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        credentials: 'include',
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        ...init,
        // Extra headers (e.g. for a raw body) are added to, not replacing, Accept and CSRF.
        headers: { ...headers, ...((init.headers as Record<string, string> | undefined) ?? {}) },
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      throw new ServiceError('NETWORK', t('common.errors.network'));
    }
    return this.handle<T>(res);
  }

  /** Turns a response into data, or into the ServiceError the API's error body describes. */
  private async handle<T>(res: Response): Promise<T> {
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as ErrorBody;
    if (!res.ok) {
      if (res.status === 409 && Array.isArray(data.conflicts)) throw new ConflictError(data.conflicts);
      const apiCode = typeof data.code === 'string' ? data.code : res.status === 401 ? 'unauthenticated' : undefined;
      if (res.status === 401 && apiCode === 'unauthenticated') this.hooks.onUnauthenticated?.();
      const retryAfterSeconds = typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : Number(res.headers.get('Retry-After')) || undefined;
      const msg = data.message ?? t('common.errors.requestFailed', { status: res.status });
      throw new ServiceError(statusCode(res.status, apiCode), msg, data.details, {
        apiCode, status: res.status, retryAfterSeconds, permission: data.permission,
        requiredBytes: data.requiredBytes, availableBytes: data.availableBytes, received: data.received,
      });
    }
    return data as T;
  }

  get = <T,>(p: string) => this.request<T>('GET', p);
  post = <T,>(p: string, b?: unknown) => this.request<T>('POST', p, b);
  patch = <T,>(p: string, b?: unknown) => this.request<T>('PATCH', p, b);
  put = <T,>(p: string, b?: unknown) => this.request<T>('PUT', p, b);
  del = <T,>(p: string, b?: unknown) => this.request<T>('DELETE', p, b);
  /** Sends a raw (non-JSON) body, e.g. file content. */
  raw = <T,>(method: string, p: string, body: BodyInit, headers: Record<string, string>) => this.request<T>(method, p, undefined, { body, headers });

  /**
   * POSTs a form with upload progress (fetch has none), e.g. file uploads. Aborting the signal
   * rejects with an AbortError.
   */
  upload<T>(path: string, form: FormData, onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<T> {
    return this.send<T>('POST', path, form, onProgress, signal);
  }

  /** Sends a form or raw body with upload progress over XHR; aborting rejects with an AbortError. */
  send<T>(method: string, path: string, body: FormData | Blob, onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, `${this.baseUrl}${path}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (body instanceof Blob) xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      const csrf = this.hooks.csrfToken?.();
      if (csrf) xhr.setRequestHeader('X-Lanova-CSRF', csrf);
      xhr.upload.onprogress = (e) => onProgress?.(e.loaded, e.lengthComputable ? e.total : 0);
      xhr.onload = () => {
        const headers = new Headers();
        const retry = xhr.getResponseHeader('Retry-After');
        if (retry) headers.set('Retry-After', retry);
        const text = xhr.status === 204 ? null : xhr.responseText;
        this.handle<T>(new Response(text, { status: xhr.status, headers })).then(resolve, reject);
      };
      xhr.onerror = () => reject(new ServiceError('NETWORK', t('common.errors.network')));
      xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (signal) {
        if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', () => xhr.abort(), { once: true });
      }
      xhr.send(body);
    });
  }

  url(path: string) {
    return `${this.baseUrl}${path}`;
  }
}

export const qs = (o: Record<string, string | number | boolean | null | undefined | string[]>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || v === '') continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
};

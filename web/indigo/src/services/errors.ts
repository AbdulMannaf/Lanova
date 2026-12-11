import type { FileItem, MoveConflict } from '../types';
import { t } from '../i18n';
import { formatBytes } from '../utils/files';

export type ServiceErrorCode = 'NOT_FOUND' | 'INVALID' | 'CONFLICT' | 'FORBIDDEN' | 'UNAUTHENTICATED' | 'NOT_IMPLEMENTED' | 'NETWORK' | 'UNKNOWN';

/** Stable `code` values from the API error body (docs/API.md) that the UI translates. */
export const KNOWN_API_CODES = ['invalid_credentials', 'locked', 'forbidden', 'outside_scope', 'csrf', 'not_found', 'conflict', 'not_implemented', 'unauthenticated', 'protected', 'insufficient_storage', 'too_large', 'upload_failed', 'outside', 'target_missing', 'not_link', 'unsupported', 'already_scheduled'] as const;
export type ApiErrorCode = (typeof KNOWN_API_CODES)[number];

export interface ServiceErrorExtra {
  /** `code` from the API error body, e.g. `invalid_credentials`. */
  apiCode?: string;
  status?: number;
  retryAfterSeconds?: number;
  permission?: string;
  /** 507 `insufficient_storage`: bytes needed and bytes free on the host. */
  requiredBytes?: number;
  availableBytes?: number;
  /** 409 `offset_mismatch`: bytes of a chunked upload the host already has. */
  received?: number;
}

export class ServiceError extends Error {
  apiCode?: string;
  status?: number;
  retryAfterSeconds?: number;
  permission?: string;
  requiredBytes?: number;
  availableBytes?: number;
  received?: number;
  constructor(
    public code: ServiceErrorCode,
    message: string,
    public details?: string[],
    extra: ServiceErrorExtra = {},
  ) {
    super(message);
    this.name = 'ServiceError';
    Object.assign(this, extra);
  }
}

export class ConflictError extends ServiceError {
  constructor(public conflicts: MoveConflict[]) {
    super('CONFLICT', t('service.conflict', { count: conflicts.length }));
    this.name = 'ConflictError';
  }
}

/**
 * An upload batch that did not fully succeed: `uploaded` files are on the host, `failed` lists the
 * files that could not be stored. `cancelled` = the user stopped it.
 */
export class UploadBatchError extends ServiceError {
  constructor(
    public outcome: 'failed' | 'cancelled',
    public uploaded: FileItem[],
    public failed: { name: string; message: string }[],
    public count: number,
  ) {
    super(
      'UNKNOWN',
      outcome === 'cancelled'
        ? t('service.upload.cancelled', { done: uploaded.length, count })
        : t('service.upload.failed', { done: uploaded.length, count, failed: failed.length }),
      failed.map((f) => `${f.name}: ${f.message}`),
    );
    this.name = 'UploadBatchError';
  }
}

/** Translated message for a known API error code, or undefined. */
export function apiCodeMessage(code: string | undefined, extra: ServiceErrorExtra = {}): string | undefined {
  if (!code || !(KNOWN_API_CODES as readonly string[]).includes(code)) return undefined;
  if (code === 'insufficient_storage' && extra.requiredBytes !== undefined && extra.availableBytes !== undefined) {
    return t('service.api.insufficientStorageSizes', { required: formatBytes(extra.requiredBytes), available: formatBytes(extra.availableBytes) });
  }
  if (code === 'locked') {
    const minutes = Math.max(1, Math.ceil((extra.retryAfterSeconds ?? 60) / 60));
    return t('service.api.locked', { count: minutes });
  }
  return t(`service.api.${code}`);
}

export function errorMessage(e: unknown): string {
  if (e instanceof ServiceError) return apiCodeMessage(e.apiCode, e) ?? e.message;
  if (e instanceof Error) return e.message;
  return t('service.generic');
}


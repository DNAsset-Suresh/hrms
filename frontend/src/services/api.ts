import type { FilePurpose } from '../types/auth';
import { extractCsrfToken } from './authAdapter';

export interface CoolingErrorDetail {
  readonly requisitionCode?: string;
  readonly requisitionTitle?: string;
  readonly rejectedAt?: string;
  readonly eligibleDate?: string;
  readonly remainingDays?: number;
  readonly candidateMessage?: string;
}

export interface ApiErrorDetails {
  readonly cooling?: CoolingErrorDetail;
  readonly [key: string]: unknown;
}

/** Structured client error parsed from FastAPI `/api/v1` error envelopes. */
export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetails;
  public readonly correlationId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: ApiErrorDetails,
    correlationId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.correlationId = correlationId;
  }
}

let csrf = '';
let bearerToken = '';
let devIdentityHeader = '';
let onUnauthenticated: () => void = () => undefined;

/** Returns true only in Vite development or test runner modes (never production builds). */
export function isDevAuthEnabled(): boolean {
  return Boolean(import.meta.env.DEV || import.meta.env.MODE === 'test');
}

export const setCsrf = (token: string): void => {
  csrf = token;
};

export const setBearerToken = (token: string): void => {
  bearerToken = token;
};

export const setDevIdentityHeader = (rawJson: string): void => {
  devIdentityHeader = isDevAuthEnabled() ? rawJson : '';
};

export const setUnauthenticatedHandler = (fn: () => void): void => {
  onUnauthenticated = fn;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuthLifecyclePath(path: string): boolean {
  return (
    path.startsWith('/auth/login') ||
    path.startsWith('/auth/dev-session') ||
    path.startsWith('/auth/logout')
  );
}

function buildAuthHeaders(
  method: string,
  hasJsonBody: boolean,
  extraHeaders?: Readonly<Record<string, string>>,
): Record<string, string> {
  return {
    ...(hasJsonBody ? { 'Content-Type': 'application/json' } : {}),
    ...(method !== 'GET' ? { 'x-csrf-token': csrf } : {}),
    ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
    ...(devIdentityHeader && isDevAuthEnabled() ? { 'X-Dev-Identity': devIdentityHeader } : {}),
    ...(extraHeaders ?? {}),
  };
}

async function ensureCsrf(force = false): Promise<string> {
  if (csrf && !force) return csrf;
  try {
    const response = await fetch('/api/v1/auth/me', {
      credentials: 'same-origin',
      headers: buildAuthHeaders('GET', false),
    });
    if (response.ok) {
      const payload: unknown = await response.json();
      const extracted = extractCsrfToken(payload);
      if (extracted !== null) {
        csrf = extracted;
      }
    }
  } catch {
    // Original caller request surfaces network failure loudly.
  }
  return csrf;
}

function parseJsonSafe(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function buildApiError(status: number, data: unknown): ApiError {
  if (isRecord(data) && isRecord(data['error'])) {
    const err = data['error'];
    return new ApiError(
      status,
      typeof err['code'] === 'string' ? err['code'] : `HTTP_${status}`,
      typeof err['message'] === 'string' ? err['message'] : `Request failed (${status}).`,
      isRecord(err['details']) ? (err['details'] as ApiErrorDetails) : undefined,
      typeof err['correlation_id'] === 'string' ? err['correlation_id'] : undefined,
    );
  }
  if (isRecord(data) && typeof data['detail'] === 'string') {
    return new ApiError(status, `HTTP_${status}`, data['detail']);
  }
  return new ApiError(status, `HTTP_${status}`, `Request failed (${status}).`);
}

async function safeFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Network connection unavailable. Check your connection and retry.',
    );
  }
}

async function sendWithCsrfRetry(
  path: string,
  method: string,
  createInit: () => RequestInit,
): Promise<Response> {
  const skipAuthGuards = isAuthLifecyclePath(path);
  if (method !== 'GET' && !skipAuthGuards) {
    await ensureCsrf();
  }

  let response = await safeFetch(`/api/v1${path}`, createInit());
  if (response.status === 403 && method !== 'GET' && !skipAuthGuards) {
    const bodyText = await response.clone().text().catch(() => '');
    if (bodyText.includes('Security token') || bodyText.toLowerCase().includes('csrf')) {
      await ensureCsrf(true);
      response = await safeFetch(`/api/v1${path}`, createInit());
    }
  }
  return response;
}

async function assertOkAndParse<T>(response: Response, path: string): Promise<T> {
  const text = await response.text();
  const data = parseJsonSafe(text);
  if (!response.ok) {
    if (response.status === 401 && !isAuthLifecyclePath(path)) {
      onUnauthenticated();
    }
    throw buildApiError(response.status, data);
  }
  return data as T;
}

export interface ApiRequestOptions {
  readonly method?: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Sends a same-origin JSON request to `/api/v1/*` with CSRF protection and typed errors. */
export async function api<T = unknown>(path: string, opts: ApiRequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const response = await sendWithCsrfRetry(path, method, () => ({
    method,
    credentials: 'same-origin',
    headers: buildAuthHeaders(method, opts.body !== undefined, opts.headers),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  }));
  return assertOkAndParse<T>(response, path);
}

export const get = <T = unknown>(path: string, headers?: Readonly<Record<string, string>>): Promise<T> =>
  api<T>(path, { method: 'GET', headers });

export const post = <T = unknown>(
  path: string,
  body: unknown = {},
  headers?: Readonly<Record<string, string>>,
): Promise<T> => api<T>(path, { method: 'POST', body, headers });

export const put = <T = unknown>(path: string, body: unknown = {}): Promise<T> =>
  api<T>(path, { method: 'PUT', body });

export const patch = <T = unknown>(path: string, body: unknown = {}): Promise<T> =>
  api<T>(path, { method: 'PATCH', body });

export const del = <T = unknown>(path: string): Promise<T> =>
  api<T>(path, { method: 'DELETE' });

/** Multipart form-data POST with CSRF token (resumes/legacy multipart uploads). */
export async function postFormData<T = unknown>(path: string, body: FormData): Promise<T> {
  const response = await sendWithCsrfRetry(path, 'POST', () => ({
    method: 'POST',
    credentials: 'same-origin',
    headers: buildAuthHeaders('POST', false),
    body,
  }));
  return assertOkAndParse<T>(response, path);
}

/** Downloads an authenticated binary/CSV response through fetch so session cookies apply. */
export async function download(path: string, filename: string): Promise<void> {
  const response = await sendWithCsrfRetry(path, 'GET', () => ({
    method: 'GET',
    credentials: 'same-origin',
    headers: buildAuthHeaders('GET', false),
  }));
  if (!response.ok) {
    const data = parseJsonSafe(await response.text());
    if (response.status === 401 && !isAuthLifecyclePath(path)) {
      onUnauthenticated();
    }
    throw buildApiError(response.status, data);
  }
  const blob = await response.blob();
  saveBlob(blob, filename);
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Three-step signed upload via FastAPI Shared Document Service bridge (`/api/v1/files/*`). */
export async function uploadFile(file: File, purpose: FilePurpose): Promise<string> {
  const init = await post<{ fileId: string; uploadUrl: string; headers: Record<string, string> }>(
    '/files/upload-url',
    {
      purpose,
      filename: file.name,
      contentType: file.type,
      size: file.size,
    },
  );
  const uploadBody = await file.arrayBuffer();
  const relPath = init.uploadUrl.startsWith('/api/v1')
    ? init.uploadUrl.slice('/api/v1'.length)
    : init.uploadUrl;
  const uploadResponse = await sendWithCsrfRetry(relPath, 'PUT', () => ({
    method: 'PUT',
    credentials: 'same-origin',
    headers: buildAuthHeaders('PUT', false, init.headers),
    body: uploadBody,
  }));
  if (!uploadResponse.ok) {
    if (uploadResponse.status === 401) {
      onUnauthenticated();
    }
    const errBody = parseJsonSafe(await uploadResponse.text().catch(() => ''));
    if (isRecord(errBody) && isRecord(errBody['error'])) {
      throw buildApiError(uploadResponse.status, errBody);
    }
    throw new ApiError(
      uploadResponse.status,
      'UPLOAD_FAILED',
      'The file could not be uploaded to storage.',
    );
  }
  await post(`/files/${init.fileId}/complete`);
  return init.fileId;
}

/** Requests a short-lived signed download URL (with optional access purpose) and opens it. */
export async function openFile(
  fileId: string,
  purpose?: string,
  navigate: (url: string) => void = (url) => window.location.assign(url),
): Promise<void> {
  const headers = purpose?.trim() ? { 'X-Access-Purpose': purpose.trim() } : undefined;
  const result = await get<{ url: string }>(`/files/${fileId}/download`, headers);
  navigate(result.url);
}

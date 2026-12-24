/** Same-origin API client. Sends the CSRF token on mutations; never stores business data in the browser. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) {
    super(message);
  }
}
let csrf = '';
export const setCsrf = (t: string) => {
  csrf = t;
};
let bearerToken = '';
export const setBearerToken = (t: string) => {
  bearerToken = t;
};
let devIdentityHeader = '';
export const setDevIdentityHeader = (rawJson: string) => {
  devIdentityHeader = rawJson;
};
let onUnauthenticated: () => void = () => undefined;
export const setUnauthenticatedHandler = (fn: () => void) => (onUnauthenticated = fn);

function buildAuthHeaders(method: string, hasBody: boolean): Record<string, string> {
  return {
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...(method !== 'GET' ? { 'x-csrf-token': csrf } : {}),
    ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
    ...(devIdentityHeader ? { 'X-Dev-Identity': devIdentityHeader } : {}),
  };
}

async function ensureCsrf(force = false): Promise<string> {
  if (csrf && !force) return csrf;
  try {
    const r = await fetch('/api/v1/auth/me', { credentials: 'same-origin' });
    if (r.ok) {
      const m = await r.json();
      if (m?.csrfToken) csrf = m.csrfToken;
    }
  } catch {
    // ignore network errors here; original request will report them
  }
  return csrf;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; raw?: boolean } = {}): Promise<T> {
  const method = opts.method || 'GET';
  if (method !== 'GET' && !path.startsWith('/auth/login')) {
    await ensureCsrf();
  }
  const send = () =>
    fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      headers: buildAuthHeaders(method, opts.body !== undefined),
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  let res = await send();
  if (res.status === 403 && method !== 'GET' && !path.startsWith('/auth/login')) {
    const clone = res.clone();
    const t = await clone.text().catch(() => '');
    if (t.includes('Security token')) {
      await ensureCsrf(true);
      res = await send();
    }
  }
  if (opts.raw && res.ok) return res as any;
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = data?.error || {};
    if (res.status === 401 && !path.startsWith('/auth/login')) onUnauthenticated();
    throw new ApiError(res.status, e.code || 'HTTP_' + res.status, e.message || `Request failed (${res.status}).`, e.details);
  }
  return data as T;
}
export const get = <T = any>(p: string) => api<T>(p);
export const post = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'POST', body });
export const put = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'PUT', body });
export const patch = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'PATCH', body });
export const del = <T = any>(p: string) => api<T>(p, { method: 'DELETE' });

/** Multipart form-data POST with CSRF token (used for direct file uploads such as resumes). */
export async function postFormData<T = any>(path: string, body: FormData): Promise<T> {
  await ensureCsrf();
  const send = () =>
    fetch(`/api/v1${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-csrf-token': csrf },
      body,
    });
  let res = await send();
  if (res.status === 403) {
    const clone = res.clone();
    const t = await clone.text().catch(() => '');
    if (t.includes('Security token')) {
      await ensureCsrf(true);
      res = await send();
    }
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = data?.error || {};
    if (res.status === 401 && !path.startsWith('/auth/login')) onUnauthenticated();
    throw new ApiError(res.status, e.code || 'HTTP_' + res.status, e.message || `Request failed (${res.status}).`, e.details);
  }
  return data as T;
}

/** Downloads an authenticated file (CSV etc.) through fetch so cookies apply. */
export async function download(path: string, filename: string) {
  const res = await api<Response>(path, { raw: true });
  const blob = await res.blob();
  saveBlob(blob, filename);
}
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Private upload: signed URL from the API, direct PUT to storage, then server-side verification. */
export async function uploadFile(file: File, purpose: 'receipt' | 'resume' | 'document' | 'case' | 'logo' | 'work_report' | 'exit') {
  const init = await post<{ fileId: string; uploadUrl: string; headers: Record<string, string> }>('/files/upload-url', { purpose, filename: file.name, contentType: file.type, size: file.size });
  const put = await fetch(init.uploadUrl, { method: 'PUT', headers: init.headers, body: file });
  if (!put.ok) throw new ApiError(put.status, 'UPLOAD_FAILED', 'The file could not be uploaded to storage.');
  await post(`/files/${init.fileId}/complete`);
  return init.fileId;
}
export async function openFile(fileId: string) {
  const r = await get<{ url: string }>(`/files/${fileId}/download`);
  window.location.assign(r.url);
}

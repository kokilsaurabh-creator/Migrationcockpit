// frontend/src/lib/api.ts
// The only way the app talks to the server. The browser never connects to the database.
const TOKEN_KEY = 'mc_session';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Fired when the server says the session is no longer valid. AuthContext signs the user out. */
export const SESSION_EXPIRED_EVENT = 'mc_session_expired';

async function gzip(text: string): Promise<Blob | null> {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return await new Response(stream).blob();
}

function describe(detail: unknown, status: number): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length) {
    // FastAPI validation errors
    const first = detail[0] as { loc?: unknown[]; msg?: string };
    const field = Array.isArray(first.loc) ? first.loc[first.loc.length - 1] : '';
    return `${field ? `${field}: ` : ''}${first.msg || 'Invalid input.'}`;
  }
  if (status === 413) return 'The request is too large. Split the data into smaller files.';
  if (status >= 500) return 'The server had a problem. Please try again.';
  return `Request failed (HTTP ${status}).`;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Compress large JSON bodies (rule uploads). */
  compress?: boolean;
  raw?: boolean;
}

export async function api<T = any>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    const json = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
    if (opts.compress && json.length > 256 * 1024) {
      const gz = await gzip(json);
      if (gz) {
        body = gz;
        headers['Content-Encoding'] = 'gzip';
      } else {
        body = json;
      }
    } else {
      body = json;
    }
  }

  let res: Response;
  try {
    res = await fetch(path, { method: opts.method || (body ? 'POST' : 'GET'), headers, body });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }

  if (res.status === 401 && token && !path.startsWith('/api/auth/login')) {
    setToken(null);
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }

  if (!res.ok) {
    let detail: unknown;
    try {
      detail = (await res.json()).detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, describe(detail, res.status));
  }
  if (opts.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const enc = encodeURIComponent;

/** Base path for one project/master workspace. */
export function ws(project: string, master: string): string {
  return `/api/ws/${enc(project)}/${enc(master)}`;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

import { getToken, clearSession } from "@/lib/session";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function detailMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string") return detail;
    // FastAPI validation errors: [{loc, msg}, ...]
    if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg);
  }
  return fallback;
}

/**
 * Call the backend. `json` sends a JSON body (POST by default); a FormData `body` is sent as a
 * multipart upload; `raw` returns the response as a Blob (for protected files).
 */
export async function api<T>(path: string, init: RequestInit & { json?: unknown; raw?: boolean } = {}): Promise<T> {
  const { json, headers, raw, ...rest } = init;
  const token = getToken();
  let resp: Response;
  try {
    resp = await fetch(`${API_URL}${path}`, {
      ...rest,
      method: rest.method ?? (json !== undefined ? "POST" : "GET"),
      headers: {
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError(0, `Cannot reach the API at ${API_URL}. Is the backend running?`);
  }

  if (raw && resp.ok) return (await resp.blob()) as T;
  const body = resp.status === 204 ? null : await resp.json().catch(() => null);
  if (!resp.ok) {
    // Only if that token is still the current one: a reply sent just before a password change must not log the user out.
    if (resp.status === 401 && token && getToken() === token) clearSession();
    throw new ApiError(resp.status, detailMessage(body, `Request failed (${resp.status})`));
  }
  return body as T;
}

/** SWR fetcher: the key is the API path. */
export const fetcher = <T>(path: string) => api<T>(path);

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Bounded retry wrapper for critical mobile transitions over flaky 3G/4G connections.
 * Reuses one stable Idempotency-Key across attempts and retries only network/5xx/timeout errors.
 */
export async function apiWithRetry<T>(
  path: string,
  init: RequestInit & {
    json?: unknown;
    raw?: boolean;
    retries?: number;
    timeoutMs?: number;
    onRetry?: (attempt: number, maxRetries: number) => void;
  } = {},
): Promise<T> {
  const { retries = 2, timeoutMs = 8000, onRetry, headers, ...rest } = init;
  const idempotencyKey = makeIdempotencyKey();

  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (rest.signal) {
      if (rest.signal.aborted) controller.abort();
      else rest.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    try {
      return await api<T>(path, {
        ...rest,
        signal: controller.signal,
        headers: {
          "Idempotency-Key": idempotencyKey,
          ...headers,
        },
      });
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : new ApiError(0, "Network error");
      const transient = apiErr.status === 0 || apiErr.status >= 500;
      const canRetry = transient && attempt < retries && (typeof navigator === "undefined" || navigator.onLine !== false);
      if (!canRetry) {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          throw new ApiError(0, "You appear to be offline. Reconnect to mobile data and retry.");
        }
        throw err;
      }
      const nextAttempt = attempt + 1;
      onRetry?.(nextAttempt, retries);
      await new Promise((resolve) => setTimeout(resolve, 600 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }
}

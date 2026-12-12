export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown> | null;

  constructor(message: string, status: number, data: Record<string, unknown> | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export type UnauthorizedHandler = (url: string, error: ApiError) => void;

const DEFAULT_API_TIMEOUT_MS = 30_000;
let unauthorizedHandler: UnauthorizedHandler | null = null;
let authSessionEpoch = 0;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function bumpAuthSessionEpoch(): number {
  authSessionEpoch += 1;
  return authSessionEpoch;
}

export async function apiRequest<T>(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
  const { timeoutMs = DEFAULT_API_TIMEOUT_MS, signal: callerSignal, ...fetchOptions } = options;
  const requestEpoch = authSessionEpoch;
  const headers: Record<string, string> = {
    ...(fetchOptions.body ? { 'Content-Type': 'application/json' } : {}),
    ...(fetchOptions.headers as Record<string, string> | undefined)
  };

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...fetchOptions,
      headers,
      signal: controller.signal
    });
    text = await res.text();
  } catch (err) {
    if (timedOut) {
      throw new ApiError('Request timed out. Please check your connection and try again.', 408);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      const err = new ApiError(
        res.ok
          ? 'Server returned an unexpected non-JSON response.'
          : `Request failed with status ${res.status}`,
        res.status
      );
      if (res.status === 401 && unauthorizedHandler && requestEpoch === authSessionEpoch) {
        unauthorizedHandler(url, err);
      }
      throw err;
    }
  }

  if (!res.ok) {
    const message =
      (typeof parsed?.error === 'string' && parsed.error) ||
      `Request failed with status ${res.status}`;
    const err = new ApiError(message, res.status, parsed);
    if (res.status === 401 && unauthorizedHandler && requestEpoch === authSessionEpoch) {
      unauthorizedHandler(url, err);
    }
    throw err;
  }

  return parsed as T;
}

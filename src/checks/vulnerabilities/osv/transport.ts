import { OsvAnalysisError, OsvUnavailableError } from "./errors.js";
import { discardResponseBody, readJsonResponse } from "./read-response.js";

export interface OsvTransportOptions {
  readonly fetch: typeof globalThis.fetch;
  readonly timeoutMs: number;
  readonly retries: number;
  readonly retryDelay: (attempt: number) => Promise<void>;
}

export type OsvRequest = (
  url: string,
  init: Omit<RequestInit, "signal" | "redirect">,
  signal: AbortSignal,
) => Promise<unknown>;

export function osvRetryDelay(attempt: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 250 * 2 ** (attempt - 1));
  });
}

function rejectedStatus(
  response: Response,
): OsvUnavailableError | OsvAnalysisError | undefined {
  const { status } = response;
  if (status >= 300 && status <= 399) {
    return new OsvAnalysisError(
      "OSV_REDIRECT_REJECTED",
      "OSV returned an unexpected redirect.",
    );
  }
  if (status === 429) {
    return new OsvUnavailableError(
      "OSV_RATE_LIMITED",
      "OSV temporarily rate-limited the vulnerability request.",
    );
  }
  if (status >= 500 && status <= 599) {
    return new OsvUnavailableError(
      "OSV_SERVICE_UNAVAILABLE",
      "OSV is temporarily unavailable.",
    );
  }
  if (!response.ok) {
    return new OsvAnalysisError(
      "OSV_HTTP_REJECTED",
      "OSV rejected the vulnerability request.",
    );
  }
  return undefined;
}

function safeRequestError(
  error: unknown,
  signal: AbortSignal,
  timeoutSignal: AbortSignal,
): OsvUnavailableError | OsvAnalysisError {
  if (
    error instanceof OsvUnavailableError ||
    error instanceof OsvAnalysisError
  ) {
    return error;
  }
  if (signal.aborted) {
    return new OsvUnavailableError(
      "OSV_REQUEST_ABORTED",
      "The OSV request was cancelled.",
    );
  }
  if (timeoutSignal.aborted) {
    return new OsvUnavailableError(
      "OSV_REQUEST_TIMEOUT",
      "OSV did not respond before the request deadline.",
    );
  }
  return new OsvUnavailableError(
    "OSV_NETWORK_UNAVAILABLE",
    "Zedbee could not connect to OSV.",
  );
}

/** A JSON request that retries outages, but never rejections or cancellation. */
export function createOsvRequest(options: OsvTransportOptions): OsvRequest {
  const { fetch: fetchImpl, timeoutMs, retries, retryDelay } = options;
  return async (url, init, signal) => {
    for (let attempt = 0; ; attempt += 1) {
      const timeout = new AbortController();
      const timeoutHandle = setTimeout(() => timeout.abort(), timeoutMs);
      const combinedSignal = AbortSignal.any([signal, timeout.signal]);
      try {
        const response = await fetchImpl(url, {
          ...init,
          redirect: "manual",
          signal: combinedSignal,
        });
        const rejected = rejectedStatus(response);
        if (rejected !== undefined) {
          await discardResponseBody(response);
          throw rejected;
        }
        return await readJsonResponse(response);
      } catch (error) {
        const safeError = safeRequestError(error, signal, timeout.signal);
        if (
          safeError instanceof OsvAnalysisError ||
          safeError.code === "OSV_REQUEST_ABORTED" ||
          attempt >= retries
        ) {
          throw safeError;
        }
        await retryDelay(attempt + 1);
      } finally {
        clearTimeout(timeoutHandle);
      }
    }
  };
}

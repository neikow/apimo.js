import type Bottleneck from 'bottleneck'
import { setTimeout } from 'node:timers/promises'
import {
  ApiConfigurationError,
  ApiRateLimitError,
  ApiResponseParseError,
  ApiRetryExhaustedError,
  ApiTimeoutError,
  isRetryable,
  throwForStatus,
} from '../errors/index.js'
import { apimoRequestContext } from './context.js'

/**
 * Back-off strategy applied between retry attempts.
 * - `exponential` — delay doubles on every retry (200 → 400 → 800 …)
 * - `linear`      — delay increases by `initialDelayMs` each time (200 → 400 → 600 …)
 * - `fixed`       — the same delay is used for every retry
 */
export type BackoffStrategy = 'exponential' | 'linear' | 'fixed'

export interface RetryConfig {
  /** Maximum total number of attempts (1 = no retries). */
  attempts: number
  /** Delay in milliseconds before the first retry. */
  initialDelayMs: number
  /** Back-off strategy applied between attempts. */
  backoff: BackoffStrategy
  /**
   * Longest `Retry-After` delay, in milliseconds, to wait for after an HTTP 429.
   * When the server asks for more, the request fails without further attempts.
   */
  maxRetryAfterMs: number
}

/**
 * Per-request configuration carried through {@link apimoRequestContext}.
 *
 * The orval-generated client functions are plain module-level functions with no
 * notion of credentials or instance state. The `Apimo` client runs each call
 * inside an `AsyncLocalStorage` scope so this context is available to the
 * mutator below — which lets multiple `Apimo` instances with different
 * credentials coexist without a shared global.
 */
export interface ApimoRequestContext {
  /** Absolute base URL, e.g. `https://api.apimo.pro`. */
  baseUrl: string
  /** Pre-computed `Basic <base64>` authorization header value. */
  authHeader: string
  /** Shared Bottleneck limiter enforcing the API rate limit. */
  limiter: Bottleneck
  /** Retry/back-off configuration. */
  retry: RetryConfig
  /** Maximum duration of each attempt in milliseconds. `0` disables the timeout. */
  timeoutMs: number
}

/** The shape every orval-generated `fetch` client function resolves to. */
export interface FetchResponse<T> {
  data: T
  status: number
  headers: Headers
}

/** Calculates the delay before the next retry attempt (1-based attempt index). */
export function retryDelayMs(attempt: number, initialDelayMs: number, backoff: BackoffStrategy): number {
  switch (backoff) {
    case 'exponential': return initialDelayMs * 2 ** (attempt - 1)
    case 'linear': return initialDelayMs * attempt
    case 'fixed': return initialDelayMs
  }
}

const DIGITS = /^\d+$/
const TRAILING_SLASHES = /\/+$/

/** Parses a `Retry-After` header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(header: string | null): number | undefined {
  const value = header?.trim()
  if (!value) {
    return undefined
  }
  if (DIGITS.test(value)) {
    return Number(value) * 1000
  }
  const date = Date.parse(value)
  return Number.isNaN(date)
    ? undefined
    : Math.max(0, date - Date.now())
}

/** Resolves the request path against the base URL, keeping the base URL's own path. */
export function resolveRequestUrl(url: string, baseUrl: string): string {
  const base = new URL(baseUrl)
  return `${base.origin}${base.pathname.replace(TRAILING_SLASHES, '')}${url}`
}

/** Settles like `promise`, or rejects with the signal's reason as soon as it aborts. */
async function abortable<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) {
    return promise
  }
  let onAbort: () => void
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) {
      onAbort()
    }
  })
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort))
}

/**
 * Indirection object so tests can stub the sleep between retries without fake
 * timers (mirrors the old `Apimo.prototype.sleep` spy point).
 */
export const retryInternals = {
  /** Rejects with the signal's reason, and clears the timer, as soon as it aborts. */
  sleep: async (ms: number, signal?: AbortSignal | null): Promise<void> => {
    try {
      await setTimeout(ms, undefined, { signal: signal ?? undefined })
    }
    catch (error) {
      throw signal?.aborted ? signal.reason : error
    }
  },
}

/**
 * Custom mutator used by every orval-generated client function.
 *
 * It centralises all HTTP concerns that the generated code is deliberately
 * agnostic about:
 *  - resolves the request URL against the configured base URL,
 *  - injects HTTP Basic authentication,
 *  - schedules the request through the shared Bottleneck limiter,
 *  - limits the duration of each attempt,
 *  - retries transient failures (429 / 5xx / network / timeout) with back-off,
 *    honouring `Retry-After` on 429,
 *  - stops as soon as the caller's `signal` aborts, rejecting with its reason,
 *  - maps non-2xx responses onto the typed `Api*Error` hierarchy.
 *
 * @throws {ApiConfigurationError} when called outside of an `Apimo` request scope.
 * @throws {ApiHttpError} (or a subclass) for non-retryable HTTP errors.
 * @throws {ApiResponseParseError} when a successful response is not valid JSON.
 * @throws {ApiRetryExhaustedError} when all retry attempts fail.
 */
export async function customFetch<T>(url: string, options: RequestInit): Promise<T> {
  const context = apimoRequestContext.getStore()
  if (!context) {
    throw new ApiConfigurationError(
      'An API call was made outside of an Apimo request context. Use the methods on an `Apimo` instance instead of calling the generated client directly.',
    )
  }

  const { baseUrl, authHeader, limiter, retry, timeoutMs } = context
  const requestUrl = resolveRequestUrl(url, baseUrl)
  const init: RequestInit = {
    ...options,
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
      ...options.headers,
    },
  }

  const { attempts, initialDelayMs, backoff, maxRetryAfterMs } = retry
  const callerSignal = options.signal

  for (let attempt = 1; ; attempt++) {
    let timeoutSignal: AbortSignal | undefined
    try {
      callerSignal?.throwIfAborted()

      const response = await abortable(limiter.schedule(() => {
        // Created here so that time spent queued in the limiter does not count.
        timeoutSignal = timeoutMs > 0
          ? AbortSignal.timeout(timeoutMs)
          : undefined
        const signals = [callerSignal, timeoutSignal].filter(signal => signal != null)
        return fetch(requestUrl, signals.length > 0
          ? {
              ...init,
              signal: AbortSignal.any(signals),
            }
          : init)
      }), callerSignal)

      if (!response.ok) {
        let responseBody: unknown
        try {
          responseBody = await response.json()
        }
        catch {
          // The body wasn't JSON — leave responseBody as undefined.
        }
        throwForStatus(response.status, requestUrl, responseBody, parseRetryAfter(response.headers.get('retry-after')))
      }

      const body = await response.text()
      let data: unknown
      try {
        data = JSON.parse(body)
      }
      catch (error) {
        throw new ApiResponseParseError(requestUrl, response.status, body, error)
      }
      return { data, status: response.status, headers: response.headers } as T
    }
    catch (error) {
      if (callerSignal?.aborted) {
        throw callerSignal.reason
      }
      if (!isRetryable(error)) {
        // Non-transient errors (4xx, etc.) — propagate immediately.
        throw error
      }

      const isTimeout = timeoutSignal?.aborted && error === timeoutSignal.reason
      const cause = isTimeout
        ? new ApiTimeoutError(requestUrl, timeoutMs)
        : error
      const retryAfterMs = error instanceof ApiRateLimitError
        ? error.retryAfterMs ?? 0
        : 0
      if (attempt >= attempts || retryAfterMs > maxRetryAfterMs) {
        throw new ApiRetryExhaustedError(attempt, cause)
      }

      const delayMs = Math.max(retryDelayMs(attempt, initialDelayMs, backoff), retryAfterMs)
      await retryInternals.sleep(delayMs, callerSignal)
    }
  }
}

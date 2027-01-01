import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { MockedFunction } from 'vitest'
import type { ApimoRequestContext } from './mutator.js'
import { createServer } from 'node:http'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiBadRequestError,
  ApiConfigurationError,
  ApiForbiddenError,
  ApiHttpError,
  ApimoError,
  ApiNotFoundError,
  ApiRateLimitError,
  ApiResponseParseError,
  ApiRetryExhaustedError,
  ApiServerError,
  ApiTimeoutError,
  ApiUnauthorizedError,
} from '../errors/index.js'
import { apimoRequestContext } from './context.js'
import { customFetch, parseRetryAfter, retryInternals } from './mutator.js'

const mockFetch = vi.fn() as MockedFunction<typeof fetch>

interface ResponseMockerConfig {
  ok?: boolean
  status?: number
  json?: () => any
  headers?: Record<string, string>
}

function makeMockResponse(config?: ResponseMockerConfig): Response {
  return {
    ok: config?.ok ?? true,
    status: config?.status ?? 200,
    json: vi.fn().mockResolvedValue(config?.json?.() ?? {}),
    text: vi.fn().mockResolvedValue(JSON.stringify(config?.json?.() ?? {})),
    headers: new Headers(config?.headers),
    statusText: 'OK',
    url: '',
    redirected: false,
    type: 'basic',
    body: null,
    bodyUsed: false,
    clone: vi.fn(),
    arrayBuffer: vi.fn(),
    blob: vi.fn(),
    formData: vi.fn(),
  } as unknown as Response
}

const AUTH = `Basic ${btoa('0:TOKEN')}`

/** A limiter stub that schedules immediately, so tests don't wait on Bottleneck. */
const passthroughLimiter = {
  schedule: <T>(fn: () => Promise<T>) => fn(),
} as unknown as ApimoRequestContext['limiter']

function makeContext(overrides?: Partial<ApimoRequestContext>): ApimoRequestContext {
  return {
    baseUrl: 'https://api.apimo.pro',
    authHeader: AUTH,
    limiter: passthroughLimiter,
    retry: {
      attempts: 1,
      initialDelayMs: 0,
      backoff: 'fixed',
      maxRetryAfterMs: 60_000,
    },
    timeoutMs: 0,
    ...overrides,
  }
}

/** Runs `customFetch` inside a request context. */
function run<T = unknown>(url: string, options: RequestInit = {}, ctx?: Partial<ApimoRequestContext>): Promise<T> {
  return apimoRequestContext.run(makeContext(ctx), () => customFetch<T>(url, options))
}

describe('customFetch (mutator)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockResolvedValue(makeMockResponse())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('throws ApiConfigurationError when called outside a request context', async () => {
    await expect(customFetch('/agencies', { method: 'GET' })).rejects.toThrowError(ApiConfigurationError)
  })

  it('resolves the URL against the base URL and injects auth headers', async () => {
    await run('/agencies', { method: 'GET' })

    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      'https://api.apimo.pro/agencies',
      {
        method: 'GET',
        headers: {
          Authorization: AUTH,
          Accept: 'application/json',
        },
      },
    )
  })

  it('merges caller-provided headers with the auth headers', async () => {
    await run('/agencies', {
      method: 'GET',
      headers: { 'X-Custom': 'value' },
    })

    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.apimo.pro/agencies',
      {
        method: 'GET',
        headers: {
          'Authorization': AUTH,
          'Accept': 'application/json',
          'X-Custom': 'value',
        },
      },
    )
  })

  it('returns the {data, status, headers} envelope on success', async () => {
    mockFetch.mockResolvedValue(makeMockResponse({
      json: () => ({ ok: true }),
    }))

    const result = await run<{ data: { ok: boolean }, status: number }>('/agencies')

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ ok: true })
  })

  it('schedules the request through the limiter', async () => {
    const schedule = vi.fn(<T>(fn: () => Promise<T>) => fn())
    await run('/agencies', {}, {
      limiter: { schedule } as unknown as ApimoRequestContext['limiter'],
    })

    expect(schedule).toHaveBeenCalledOnce()
  })

  describe('hTTP error mapping', () => {
    const nonRetryable = [
      { status: 400, ErrorClass: ApiBadRequestError },
      { status: 401, ErrorClass: ApiUnauthorizedError },
      { status: 403, ErrorClass: ApiForbiddenError },
      { status: 404, ErrorClass: ApiNotFoundError },
    ] as const

    for (const { status, ErrorClass } of nonRetryable) {
      it(`throws ${ErrorClass.name} for HTTP ${status} (no retry)`, async () => {
        mockFetch.mockResolvedValue(makeMockResponse({
          ok: false,
          status,
          json: () => null,
        }))
        const error = await run('/path', {}, {
          retry: {
            attempts: 3,
            initialDelayMs: 0,
            backoff: 'fixed',
            maxRetryAfterMs: 60_000,
          },
        }).catch(e => e)
        expect(error).toBeInstanceOf(ErrorClass)
        expect(error).toBeInstanceOf(ApiHttpError)
        expect(error).toBeInstanceOf(ApimoError)
        expect(mockFetch).toHaveBeenCalledTimes(1)
      })
    }

    const retryable = [
      { status: 429, ErrorClass: ApiRateLimitError },
      { status: 500, ErrorClass: ApiServerError },
      { status: 503, ErrorClass: ApiServerError },
    ] as const

    for (const { status, ErrorClass } of retryable) {
      it(`wraps ${ErrorClass.name} for HTTP ${status} in ApiRetryExhaustedError`, async () => {
        mockFetch.mockResolvedValue(makeMockResponse({
          ok: false,
          status,
          json: () => null,
        }))
        const error = await run('/path').catch(e => e)
        expect(error).toBeInstanceOf(ApiRetryExhaustedError)
        expect((error as ApiRetryExhaustedError).cause).toBeInstanceOf(ErrorClass)
      })
    }

    it('attaches the response body to the error when available', async () => {
      const body = { error: 'Not found', code: 42 }
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 404,
        json: () => body,
      }))
      const error = await run('/path').catch(e => e)
      expect((error as ApiNotFoundError).responseBody).toEqual(body)
    })

    it('attaches the request URL to the error', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 401,
        json: () => null,
      }))
      const error = await run('/agencies').catch(e => e)
      expect((error as ApiUnauthorizedError).url).toContain('agencies')
    })

    it('handles a non-JSON error body gracefully', async () => {
      mockFetch.mockResolvedValue({
        ...makeMockResponse({ ok: false, status: 500 }),
        json: vi.fn().mockRejectedValue(new SyntaxError('Unexpected token')),
      } as unknown as Response)
      const error = await run('/path').catch(e => e)
      const cause = (error as ApiRetryExhaustedError).cause
      expect(cause).toBeInstanceOf(ApiServerError)
      expect((cause as ApiServerError).responseBody).toBeUndefined()
    })

    it('throws a generic ApiHttpError for unmapped non-retryable status codes', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 418,
        json: () => null,
      }))
      const error = await run('/path').catch(e => e)
      expect(error).toBeInstanceOf(ApiHttpError)
      expect((error as ApiHttpError).statusCode).toBe(418)
    })
  })

  describe('retry behaviour', () => {
    const retry3 = {
      retry: {
        attempts: 3,
        initialDelayMs: 0,
        backoff: 'fixed' as const,
        maxRetryAfterMs: 60_000,
      },
    }

    it('retries the configured number of times on a 500', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 500,
        json: () => null,
      }))
      await run('/path', {}, retry3).catch(() => {})
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })

    it('retries on 429', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 429,
        json: () => null,
      }))
      await run('/path', {}, retry3).catch(() => {})
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })

    it('does NOT retry on 400', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 400,
        json: () => null,
      }))
      await run('/path', {}, retry3).catch(() => {})
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('retries on network-level errors (fetch rejection)', async () => {
      mockFetch
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(makeMockResponse({
          ok: true,
          status: 200,
          json: () => ({ ok: true }),
        }))

      const result = await run<{ data: { ok: boolean } }>('/path', {}, retry3)
      expect(result.data).toEqual({ ok: true })
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })

    it('succeeds on a later attempt after transient failures', async () => {
      mockFetch
        .mockResolvedValueOnce(makeMockResponse({
          ok: false,
          status: 503,
          json: () => null,
        }))
        .mockResolvedValueOnce(makeMockResponse({
          ok: true,
          status: 200,
          json: () => ({ value: 42 }),
        }))

      const result = await run<{ data: { value: number } }>('/path', {}, retry3)
      expect(result.data).toEqual({ value: 42 })
      expect(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('carries the attempts count on ApiRetryExhaustedError', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 500,
        json: () => null,
      }))
      const error = await run('/path', {}, retry3).catch(e => e)
      expect((error as ApiRetryExhaustedError).attempts).toBe(3)
    })

    it.each([
      {
        backoff: 'exponential' as const,
        expected: [100, 200],
      },
      {
        backoff: 'linear' as const,
        expected: [100, 200],
      },
      {
        backoff: 'fixed' as const,
        expected: [100, 100],
      },
    ])('applies $backoff backoff delays', async ({ backoff, expected }) => {
      const sleepSpy = vi.spyOn(retryInternals, 'sleep').mockResolvedValue(undefined)
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 500,
        json: () => null,
      }))

      await run('/path', {}, {
        retry: {
          attempts: 3,
          initialDelayMs: 100,
          backoff,
          maxRetryAfterMs: 60_000,
        },
      }).catch(() => {})

      expect(sleepSpy).toHaveBeenCalledTimes(2)
      expect(sleepSpy).toHaveBeenNthCalledWith(1, expected[0], undefined)
      expect(sleepSpy).toHaveBeenNthCalledWith(2, expected[1], undefined)
      sleepSpy.mockRestore()
    })
  })

  it.each([
    ['https://proxy.test/apimo', 'https://proxy.test/apimo/agencies?limit=1'],
    ['https://proxy.test/apimo/', 'https://proxy.test/apimo/agencies?limit=1'],
    ['https://proxy.test', 'https://proxy.test/agencies?limit=1'],
  ])('resolves paths against the base URL %s', async (baseUrl, expected) => {
    await run('/agencies?limit=1', {}, { baseUrl })
    expect(mockFetch.mock.calls[0][0]).toBe(expected)
  })

  it('reports invalid JSON in a successful response without retrying', async () => {
    const html = `<html>${'x'.repeat(500)}</html>`
    mockFetch.mockResolvedValue(new Response(html, { status: 200 }))

    const error = await run('/path', {}, {
      retry: {
        attempts: 3,
        initialDelayMs: 0,
        backoff: 'fixed',
        maxRetryAfterMs: 0,
      },
    }).catch(e => e)

    expect(error).toBeInstanceOf(ApiResponseParseError)
    expect(error).toMatchObject({
      url: 'https://api.apimo.pro/path',
      statusCode: 200,
      bodyExcerpt: html.slice(0, 200),
    })
    expect(error.cause).toBeInstanceOf(SyntaxError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  describe('retry-After', () => {
    const retry = {
      attempts: 2,
      initialDelayMs: 100,
      backoff: 'fixed' as const,
      maxRetryAfterMs: 10_000,
    }

    function mockRateLimit(retryAfter: string) {
      mockFetch.mockResolvedValue(makeMockResponse({
        ok: false,
        status: 429,
        headers: { 'Retry-After': retryAfter },
      }))
    }

    it.each([
      ['longer than the back-off', '5', 5000],
      ['shorter than the back-off', '0', 100],
      ['invalid', 'soon', 100],
    ])('waits for the right delay when it is %s', async (_label, header, expected) => {
      const sleep = vi.spyOn(retryInternals, 'sleep').mockResolvedValue(undefined)
      mockRateLimit(header)

      await run('/path', {}, { retry }).catch(() => {})

      expect(sleep).toHaveBeenCalledExactlyOnceWith(expected, undefined)
      sleep.mockRestore()
    })

    it('gives up at once when it exceeds maxRetryAfterMs', async () => {
      mockRateLimit('11')

      const error = await run('/path', {}, { retry }).catch(e => e)

      expect(error).toBeInstanceOf(ApiRetryExhaustedError)
      expect(error.attempts).toBe(1)
      expect(error.cause).toMatchObject({ statusCode: 429, retryAfterMs: 11_000 })
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('parses HTTP dates', () => {
      vi.useFakeTimers({
        now: Date.parse('2026-01-01T00:00:00Z'),
      })
      expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:30 GMT')).toBe(30_000)
      expect(parseRetryAfter('Wed, 31 Dec 2025 00:00:00 GMT')).toBe(0)
      vi.useRealTimers()
    })
  })
})

describe('retryInternals.sleep', () => {
  it('clears its timer when the signal aborts', async () => {
    const countTimers = () => process.getActiveResourcesInfo().filter(type => type === 'Timeout').length
    const before = countTimers()
    const controller = new AbortController()
    const reason = new Error('cancelled')

    const promise = retryInternals.sleep(60_000, controller.signal)
    expect(countTimers()).toBe(before + 1)
    controller.abort(reason)

    await expect(promise).rejects.toBe(reason)
    expect(countTimers()).toBe(before)
  })
})

describe('customFetch against a server that stalls', () => {
  let server: Server
  let baseUrl: string
  let requests: number

  beforeEach(async () => {
    requests = 0
    server = createServer((request, response) => {
      requests++
      // `/body` sends the headers and part of the body; other paths send nothing.
      if (request.url === '/body') {
        response.write('[')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  it.each(['/headers', '/body'])('times out and retries (%s)', async (path) => {
    const retry = {
      attempts: 2,
      initialDelayMs: 0,
      backoff: 'fixed' as const,
      maxRetryAfterMs: 0,
    }

    const error = await run(path, {}, { baseUrl, retry, timeoutMs: 100 }).catch(e => e)

    expect(error).toBeInstanceOf(ApiRetryExhaustedError)
    expect(error.cause).toBeInstanceOf(ApiTimeoutError)
    expect(error.cause).toMatchObject({ url: `${baseUrl}${path}`, timeoutMs: 100 })
    expect(requests).toBe(2)
  })

  it.each(['/headers', '/body'])('rejects with the reason of the caller\'s signal, without retrying (%s)', async (path) => {
    const controller = new AbortController()
    const reason = new Error('cancelled')
    const promise = run(path, { signal: controller.signal }, {
      baseUrl,
      timeoutMs: 5000,
      retry: {
        attempts: 3,
        initialDelayMs: 0,
        backoff: 'fixed',
        maxRetryAfterMs: 0,
      },
    })
    setTimeout(() => controller.abort(reason), 50)

    await expect(promise).rejects.toBe(reason)
    expect(requests).toBe(1)
  })

  it('sends nothing when the signal is already aborted', async () => {
    await expect(run('/headers', {
      signal: AbortSignal.abort(),
    }, { baseUrl })).rejects.toMatchObject({ name: 'AbortError' })
    expect(requests).toBe(0)
  })

  it('stops waiting between attempts when the signal aborts', async () => {
    server.removeAllListeners('request')
    server.on('request', (_, response) => {
      response.statusCode = 503
      response.end()
    })
    const signal = AbortSignal.timeout(100)

    const promise = run('/path', { signal }, {
      baseUrl,
      retry: {
        attempts: 2,
        initialDelayMs: 60_000,
        backoff: 'fixed',
        maxRetryAfterMs: 0,
      },
    })

    await expect(promise).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})

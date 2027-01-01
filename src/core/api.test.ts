import type { MockedFunction } from 'vitest'
import type { ApiCulture } from '../consts/languages.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiConfigurationError,
  ApimoError,
  ApiResponseValidationError,
} from '../errors/index.js'
import { DummyCache } from '../services/storage/dummy.cache.js'
import { MemoryCache } from '../services/storage/memory.cache.js'
import { Apimo, DEFAULT_BASE_URL } from './api.js'

const mockFetch = vi.fn() as MockedFunction<typeof fetch>

const PROVIDER = '0'
const TOKEN = 'TOKEN'
const BASIC_AUTH = `Basic ${btoa(`${PROVIDER}:${TOKEN}`)}`

interface ResponseMockerConfig {
  ok?: boolean
  status?: number
  json?: () => any
}

function makeMockResponse(config?: ResponseMockerConfig): Response {
  return {
    ok: config?.ok ?? true,
    status: config?.status ?? 200,
    json: vi.fn().mockResolvedValue(config?.json?.() ?? {}),
    text: vi.fn().mockResolvedValue(JSON.stringify(config?.json?.() ?? {})),
    headers: new Headers(),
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

/**
 * Builds an Apimo client with retries disabled.
 */
function makeApi(overrides: Record<string, unknown> = {}) {
  return new Apimo(PROVIDER, TOKEN, {
    retry: { attempts: 1 },
    ...overrides,
  })
}

describe('apimo', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockResolvedValue(makeMockResponse())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  describe('constructor', () => {
    it('accepts a provider, token and base config', () => {
      expect(makeApi()).toBeInstanceOf(Apimo)
    })

    it('uses the default config when none is provided', () => {
      const api = new Apimo(PROVIDER, TOKEN)
      expect(api.config).toStrictEqual({
        baseUrl: DEFAULT_BASE_URL,
        culture: 'en' as ApiCulture,
        retry: {
          attempts: 3,
          initialDelayMs: 200,
          backoff: 'exponential',
          maxRetryAfterMs: 60_000,
        },
        timeoutMs: 30_000,
        catalogs: {
          cache: {
            active: true,
            adapter: expect.any(MemoryCache),
          },
        },
        validateResponse: 'warn',
      })
    })

    it('merges custom config with defaults', () => {
      const api = new Apimo('provider', 'token', {
        baseUrl: 'https://custom.api.com',
        culture: 'fr' as ApiCulture,
        retry: { attempts: 5 },
      })

      expect(api.config.baseUrl).toBe('https://custom.api.com')
      expect(api.config.culture).toBe('fr')
      expect(api.config.retry).toEqual({
        attempts: 5,
        initialDelayMs: 200,
        backoff: 'exponential',
        maxRetryAfterMs: 60_000,
      })
    })

    it('uses the provided cache adapter', () => {
      const api = new Apimo('provider', 'token', {
        catalogs: {
          cache: {
            adapter: new DummyCache(),
          },
        },
      })
      expect(api.cache).toBeInstanceOf(DummyCache)
    })

    it('falls back to DummyCache when caching is disabled', () => {
      const api = new Apimo('provider', 'token', {
        catalogs: {
          cache: {
            active: false,
            adapter: new MemoryCache(),
          },
        },
      })
      expect(api.cache).toBeInstanceOf(DummyCache)
    })

    it('keeps the defaults for options set to undefined', () => {
      const api = new Apimo(PROVIDER, TOKEN, {
        baseUrl: undefined,
        timeoutMs: undefined,
        retry: { maxRetryAfterMs: undefined },
        catalogs: {
          cache: { active: undefined, adapter: undefined },
        },
      })
      expect(api.config).toStrictEqual(new Apimo(PROVIDER, TOKEN).config)
    })

    it('gives each client its own default cache', () => {
      expect(new Apimo(PROVIDER, TOKEN).cache).not.toBe(new Apimo(PROVIDER, TOKEN).cache)
    })

    it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('throws ApiConfigurationError for timeoutMs %s', (timeoutMs) => {
      expect(() => new Apimo(PROVIDER, TOKEN, { timeoutMs })).toThrowError(ApiConfigurationError)
    })

    it.each([
      ['empty provider', '', TOKEN],
      ['blank provider', '   ', TOKEN],
      ['empty token', PROVIDER, ''],
      ['blank token', PROVIDER, '   '],
    ])('throws ApiConfigurationError for %s', (_label, provider, token) => {
      expect(() => new Apimo(provider, token)).toThrowError(ApiConfigurationError)
    })

    it('throws ApiConfigurationError for an invalid baseUrl', () => {
      expect(() => new Apimo(PROVIDER, TOKEN, { baseUrl: 'not-a-url' })).toThrowError(ApiConfigurationError)
    })

    it('apiConfigurationError is an ApimoError', () => {
      expect(() => new Apimo('', TOKEN)).toThrowError(ApimoError)
    })
  })

  describe('fetchProperties', () => {
    it('requests the agency properties endpoint with Basic auth', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => ({ total_items: 0, timestamp: 0, properties: [] }),
      }))

      await makeApi().fetchProperties(123, { limit: 10, offset: 0 })

      const [url, init] = mockFetch.mock.calls[0]
      expect(url).toContain('/agencies/123/properties')
      expect(url).toContain('limit=10')
      expect((init?.headers as Record<string, string>).Authorization).toBe(BASIC_AUTH)
    })

    // Regression: the production error was
    //   [properties.0.user.firstname] Invalid input: expected string, received undefined
    // The OpenAPI spec marks every User field optional, so a property whose
    // `user` is missing firstname/lastname/language/group/email must now parse.
    it('parses properties even when user fields are missing (regression)', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => ({
          total_items: 1,
          timestamp: 1712000000,
          properties: [
            {
              id: 1,
              user: { id: 7 },
            },
          ],
        }),
      }))

      const result = await makeApi().fetchProperties(123)

      expect(result.properties?.[0]?.id).toBe(1)
      expect(result.properties?.[0]?.user?.id).toBe(7)
    })

    it('throws ApiResponseValidationError when the body shape is wrong (validateResponse: error)', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => ({ total_items: 'not-a-number' }),
      }))

      await expect(makeApi({ validateResponse: 'error' }).fetchProperties(123)).rejects.toThrowError(ApiResponseValidationError)
    })

    it('warns and returns the raw payload instead of throwing (default validateResponse: warn)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => ({ total_items: 'not-a-number' }),
      }))

      const result = await makeApi().fetchProperties(123)

      expect(warn).toHaveBeenCalled()
      expect((result as { total_items: unknown }).total_items).toBe('not-a-number')
      warn.mockRestore()
    })

    // The vendored OpenAPI spec is stricter than what Apimo actually returns:
    // numbers come as strings (and vice-versa), dates are `YYYY-MM-DD HH:MM:SS`,
    // and `null` stands in for "no value". The generated schemas are loosened
    // (see scripts/lenient-zod.mjs) so such payloads parse under the strictest
    // `validateResponse: 'error'` mode without ever falling back to passthrough.
    it('coerces and tolerates the real Apimo response shape (regression)', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => ({
          total_items: 1,
          timestamp: 1712000000,
          properties: [
            {
              id: 1,
              reference: 12345, // number where spec says string
              ranking: null, // null where spec says number
              availability: '15', // string where spec says number
              user: { id: '7', agency: '99', created_at: '2024-06-26 14:30:00' },
              view: {
                type: null,
                landscape: ['6'],
              },
              construction: { method: null, construction_year: '1990' },
              floor: {
                type: null,
                value: null,
                levels: '2',
                floors: '5',
              },
              orientations: ['16'],
              areas: [
                { type: 1, number: 2, area: 20 },
              ],
              created_at: '2024-06-26 14:30:00',
              updated_at: '2024-06-26 14:30:00',
            },
          ],
        }),
      }))

      const result = await makeApi({ validateResponse: 'error' }).fetchProperties(123)
      const property = result.properties?.[0]

      expect(property?.id).toBe(1)
      expect(property?.reference).toBe('12345') // coerced to string
      expect(property?.ranking).toBeNull() // null preserved, not coerced to 0
      expect(property?.availability).toBe(15) // coerced to number
      expect(property?.user?.id).toBe(7)
      expect(property?.view?.landscape?.[0]).toBe(6)
      expect(property?.created_at).toBe('2024-06-26 14:30:00') // lenient date string
    })
  })

  describe('partially invalid responses (validateResponse: warn)', () => {
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    function mockProperties(properties: unknown[], fields: object = {}) {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => ({ total_items: '9', properties, ...fields }),
      }))
    }

    it('accepts stringified and unlisted enum values', async () => {
      mockProperties([
        { type: '1', subtype: 117, rooms: '3' },
      ])

      const result = await makeApi({ validateResponse: 'error' }).fetchProperties(1)

      expect(result.properties).toEqual([
        { type: 1, subtype: 117, rooms: 3 },
      ])
    })

    it('reads empty strings as null, including in fields the spec marks nullable', async () => {
      mockProperties([
        {
          rooms: '',
          parent: '',
          price: { fees: '' },
          area: { total: '' },
        },
      ])

      const result = await makeApi({ validateResponse: 'error' }).fetchProperties(1)

      expect(result.properties).toEqual([
        {
          rooms: null,
          parent: null,
          price: { fees: null },
          area: { total: null },
        },
      ])
    })

    it('keeps only the invalid list items raw, in their original order', async () => {
      mockProperties([
        { id: '1' },
        { id: 'bad', rooms: '3' },
        { id: '3' },
        { id: {} },
        { id: '5' },
      ])

      const result = await makeApi().fetchProperties(1)

      expect(result).toEqual({
        total_items: 9,
        properties: [
          { id: 1 },
          { id: 'bad', rooms: '3' },
          { id: 3 },
          { id: {} },
          { id: 5 },
        ],
      })
      expect(console.warn).toHaveBeenCalledOnce()
    })

    it('keeps an invalid top-level field raw without affecting the list', async () => {
      mockProperties([
        { id: '1' },
      ], { timestamp: 'bad' })

      const result = await makeApi().fetchProperties(1)

      expect(result).toEqual({
        total_items: 9,
        timestamp: 'bad',
        properties: [
          { id: 1 },
        ],
      })
    })

    it('isolates invalid items of a top-level array', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 'bad', name: 'A' },
          { id: '2', name: 'B' },
        ],
      }))

      const result = await makeApi().fetchCatalog('property_type')

      expect(result).toEqual([
        { id: 'bad', name: 'A' },
        { id: 2, name: 'B' },
      ])
    })

    it('returns a payload of an unexpected type unchanged', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => 'nope',
      }))

      expect(await makeApi().fetchProperties(1)).toBe('nope')
    })
  })

  describe('fetchCatalogs', () => {
    it('returns the catalog list', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { name: 'property_type', path: '/catalogs/property_type' },
        ],
      }))

      const result = await makeApi().fetchCatalogs()
      expect(result).toEqual([
        { name: 'property_type', path: '/catalogs/property_type' },
      ])
    })
  })

  describe('catalog cache helpers', () => {
    it('populates the cache and resolves an entry by id', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, name: 'Apartment', name_plurial: 'Apartments' },
          { id: 2, name: 'House', name_plurial: 'Houses' },
        ],
      }))

      const api = makeApi()
      const entry = await api.populateCache('property_type', 'en', 1)
      expect(entry).toEqual({ name: 'Apartment', namePlural: 'Apartments' })
    })

    it('returns null when the requested id is absent', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, name: 'Apartment', name_plurial: 'Apartments' },
        ],
      }))

      const entry = await makeApi().populateCache('property_type', 'en', 999)
      expect(entry).toBeNull()
    })

    it('getCatalogEntries fetches from the API on a cache miss', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, name: 'Apartment', name_plurial: 'Apartments' },
        ],
      }))

      const entries = await makeApi().getCatalogEntries('property_type', { culture: 'en' })
      expect(entries).toEqual([
        {
          id: 1,
          name: 'Apartment',
          name_plurial: 'Apartments',
          culture: undefined,
        },
      ])
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        'caching is disabled',
        { active: false },
      ],
      [
        'the adapter is a DummyCache',
        {
          adapter: new DummyCache(),
        },
      ],
    ])('getCatalogEntries returns the fetched entries when %s', async (_label, cache) => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, name: 'Apartment' },
        ],
      }))

      const entries = await makeApi({
        catalogs: { cache },
      }).getCatalogEntries('property_type')

      expect(entries).toEqual([
        { id: 1, name: 'Apartment' },
      ])
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('getCatalogEntries returns the same shape on a miss and on a hit', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, culture: 'en', name: 'Apartment' },
        ],
      }))
      const api = makeApi()

      const miss = await api.getCatalogEntries('property_type')
      const hit = await api.getCatalogEntries('property_type')

      expect(miss).toStrictEqual(hit)
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('shares one request between concurrent lookups of the same catalog', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, name: 'Apartment' },
        ],
      }))
      const api = makeApi()

      const lookups: Promise<unknown>[] = []
      for (let i = 0; i < 30; i++) {
        lookups.push(api.getCatalogEntry('property_type', 1))
      }
      const names = await Promise.all(lookups)
      expect(names).toEqual(Array.from({ length: 30 }).fill({ name: 'Apartment', namePlural: undefined }))
      expect(mockFetch).toHaveBeenCalledTimes(1)

      await Promise.all([
        api.getCatalogEntry('property_type', 1, { culture: 'fr' }),
        api.getCatalogEntry('property_status', 1),
      ])
      expect(mockFetch).toHaveBeenCalledTimes(3)
    })

    it('sends a new request after a shared one fails', async () => {
      mockFetch.mockResolvedValueOnce(makeMockResponse({ ok: false, status: 404 }))
      const api = makeApi()

      const results = await Promise.allSettled([
        api.getCatalogEntry('tags', 1),
        api.getCatalogEntry('tags', 1),
      ])
      expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
      expect(mockFetch).toHaveBeenCalledTimes(1)

      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [
          { id: 1, name: 'Tag' },
        ],
      }))
      expect(await api.getCatalogEntry('tags', 1)).toEqual({ name: 'Tag', namePlural: undefined })
    })

    it('encodes catalog names in the request path', async () => {
      mockFetch.mockResolvedValue(makeMockResponse({
        json: () => [],
      }))
      await makeApi().fetchCatalog('../agencies')
      expect(mockFetch.mock.calls[0][0]).toContain('/catalogs/..%2Fagencies')
    })
  })
})

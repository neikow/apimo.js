import type { RedisCacheClient } from './redis.cache.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Apimo } from '../../core/api.js'
import { RedisCache } from './redis.cache.js'
import { CacheExpiredError } from './types.js'

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000

const entries = [
  { id: 1, name: 'House', name_plurial: 'Houses' },
  { id: 2, name: 'Land', name_plurial: undefined },
]

function createClient() {
  const store = new Map<string, string>()
  const client = {
    get: vi.fn<RedisCacheClient['get']>(async key => store.get(key) ?? null),
    set: vi.fn<RedisCacheClient['set']>(async (key, value) => store.set(key, value)),
  }
  return { client, store }
}

describe('cache - Redis', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date'],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('returns stored entries', async () => {
    const cache = new RedisCache(createClient().client)
    await cache.setEntries('property_type', 'en', entries)

    expect(await cache.getEntries('property_type', 'en')).toEqual(entries)
    expect(await cache.getEntry('property_type', 'en', 1)).toEqual({ name: 'House', namePlural: 'Houses' })
    expect(await cache.getEntry('property_type', 'en', 999)).toBeNull()
  })

  it('shares entries between instances using the same client', async () => {
    const { client } = createClient()
    await new RedisCache(client).setEntries('property_type', 'en', entries)

    expect(await new RedisCache(client).getEntries('property_type', 'en')).toEqual(entries)
  })

  it('uses one key per catalog and culture', async () => {
    const { client, store } = createClient()
    const cache = new RedisCache(client)
    await cache.setEntries('property_type', 'en', entries)
    await cache.setEntries('property_type', 'fr', entries)
    await cache.setEntries('tags', 'en', entries)

    expect([
      ...store.keys(),
    ]).toEqual([
      'apimo:catalogs:property_type:en',
      'apimo:catalogs:property_type:fr',
      'apimo:catalogs:tags:en',
    ])
  })

  it('applies a custom key prefix', async () => {
    const { client, store } = createClient()
    await new RedisCache(client, { keyPrefix: 'site-a/' }).setEntries('tags', 'en', entries)

    expect([
      ...store.keys(),
    ]).toEqual(['site-a/tags:en'])
  })

  it('throws CacheExpiredError when the key is missing', async () => {
    const cache = new RedisCache(createClient().client)

    await expect(cache.getEntry('tags', 'en', 1)).rejects.toThrow(CacheExpiredError)
    await expect(cache.getEntries('tags', 'en')).rejects.toThrow(CacheExpiredError)
  })

  it.each([
    ['the default expiration', undefined, ONE_WEEK_MS],
    ['a custom expiration', 1000, 1000],
  ])('throws CacheExpiredError after %s', async (_, cacheExpirationMs, expectedMs) => {
    const cache = new RedisCache(createClient().client, { cacheExpirationMs })
    await cache.setEntries('tags', 'en', entries)

    vi.setSystemTime(Date.now() + expectedMs)
    expect(await cache.getEntries('tags', 'en')).toEqual(entries)

    vi.setSystemTime(Date.now() + 1)
    await expect(cache.getEntry('tags', 'en', 1)).rejects.toThrow(CacheExpiredError)
    await expect(cache.getEntries('tags', 'en')).rejects.toThrow(CacheExpiredError)
  })

  it.each([
    ['invalid JSON', '{"timestamp":'],
    ['an empty string', ''],
    ['null', 'null'],
    ['a missing timestamp', '{"cache":{}}'],
    ['a missing cache', `{"timestamp":${Number.MAX_SAFE_INTEGER}}`],
  ])('treats %s as a miss, then recovers', async (_, value) => {
    const { client, store } = createClient()
    const cache = new RedisCache(client)
    store.set('apimo:catalogs:tags:en', value)

    await expect(cache.getEntry('tags', 'en', 1)).rejects.toThrow(CacheExpiredError)
    await expect(cache.getEntries('tags', 'en')).rejects.toThrow(CacheExpiredError)

    await cache.setEntries('tags', 'en', entries)
    expect(await cache.getEntries('tags', 'en')).toEqual(entries)
  })

  it('propagates client errors', async () => {
    const error = new Error('ECONNREFUSED')
    const { client } = createClient()
    client.get.mockRejectedValue(error)
    client.set.mockRejectedValue(error)
    const cache = new RedisCache(client)

    await expect(cache.getEntry('tags', 'en', 1)).rejects.toBe(error)
    await expect(cache.getEntries('tags', 'en')).rejects.toBe(error)
    await expect(cache.setEntries('tags', 'en', entries)).rejects.toBe(error)
  })

  it('is populated once by an Apimo client', async () => {
    const fetchMock = vi.fn(async () => Response.json([
      { id: 1, name: 'House', name_plurial: 'Houses' },
    ]))
    vi.stubGlobal('fetch', fetchMock)
    const { client } = createClient()
    const createApi = () => new Apimo('1', 'token', {
      catalogs: {
        cache: {
          adapter: new RedisCache(client),
        },
      },
    })

    expect(await createApi().getCatalogEntry('property_type', 1)).toEqual({ name: 'House', namePlural: 'Houses' })
    expect(await createApi().getCatalogEntry('property_type', 1)).toEqual({ name: 'House', namePlural: 'Houses' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

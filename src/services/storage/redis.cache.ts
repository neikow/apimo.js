import type { CatalogName } from '../../consts/catalogs.js'
import type { ApiCulture } from '../../consts/languages.js'
import type { CatalogEntry } from '../../schemas/common.js'
import type { SerializedEntries } from './serialization.js'
import type { ApiCacheAdapter, CatalogEntryName } from './types.js'
import { deserializeCatalog, MS_IN_ONE_WEEK, serializeCatalog, toCatalogEntries } from './serialization.js'
import { CacheExpiredError } from './types.js'

const DEFAULT_KEY_PREFIX = 'apimo:catalogs:'

/** The commands `RedisCache` needs. Clients from `redis` and `ioredis` both provide them. */
export interface RedisCacheClient {
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string) => Promise<unknown>
}

export interface RedisCacheSettings {
  /** Prepended to every key. Defaults to `apimo:catalogs:`. */
  keyPrefix?: string
  /** How long a catalog stays valid, in milliseconds. Defaults to one week. */
  cacheExpirationMs?: number
}

/**
 * Stores catalogs in Redis, under one key per catalog and culture.
 *
 * The caller owns the client: connecting, handling its `error` events and
 * closing it. Client errors are propagated rather than reported as a miss.
 */
export class RedisCache implements ApiCacheAdapter {
  private readonly keyPrefix: string
  private readonly cacheExpirationMs: number

  constructor(private readonly client: RedisCacheClient, settings?: RedisCacheSettings) {
    this.keyPrefix = settings?.keyPrefix ?? DEFAULT_KEY_PREFIX
    this.cacheExpirationMs = settings?.cacheExpirationMs ?? MS_IN_ONE_WEEK
  }

  async setEntries(catalogName: CatalogName, culture: ApiCulture, entries: CatalogEntry[]): Promise<void> {
    // No Redis TTL, because clients disagree on how to pass one to `set`. The
    // expiry is computed from the stored timestamp instead.
    await this.client.set(this.getCacheKey(catalogName, culture), serializeCatalog(entries))
  }

  async getEntry(catalogName: CatalogName, culture: ApiCulture, id: number): Promise<CatalogEntryName | null> {
    const cache = await this.readCatalog(catalogName, culture)
    return cache[id.toString()] ?? null
  }

  async getEntries(catalogName: CatalogName, culture: ApiCulture): Promise<CatalogEntry[]> {
    return toCatalogEntries(await this.readCatalog(catalogName, culture))
  }

  private async readCatalog(catalogName: CatalogName, culture: ApiCulture): Promise<SerializedEntries> {
    const data = await this.client.get(this.getCacheKey(catalogName, culture))
    if (data === null) {
      throw new CacheExpiredError()
    }
    return deserializeCatalog(data, this.cacheExpirationMs)
  }

  private getCacheKey(catalogName: CatalogName, culture: ApiCulture) {
    return `${this.keyPrefix}${catalogName}:${culture}`
  }
}

import type { z } from 'zod'
import type { ApimoRequestContext, RetryConfig } from '../api/mutator.js'
import type { CatalogName } from '../consts/catalogs.js'
import type { ApiCulture } from '../consts/languages.js'
import type { GetCatalogParams, ListAgenciesParams, ListPropertiesParams } from '../generated/client/model/index.js'
import type { CatalogEntry } from '../schemas/common.js'
import type { ApiCacheAdapter, CatalogEntryName } from '../services/storage/types.js'
import type { DeepPartial } from '../types/index.js'
import type { ApiSearchParams } from '../utils/url.js'
import Bottleneck from 'bottleneck'
import { mergeAndCompare } from 'merge-anything'
import { apimoRequestContext } from '../api/context.js'
import { ApiConfigurationError, ApiResponseValidationError } from '../errors/index.js'
import {
  getCatalog,
  listAgencies,
  listCatalogs,
  listProperties,
  listUsers,
} from '../generated/client/apimo.js'
import {
  GetCatalogResponse,
  ListAgenciesResponse,
  ListCatalogsResponse,
  ListPropertiesResponse,
  ListUsersResponse,
} from '../generated/zod/apimo.zod.js'
import { DummyCache } from '../services/storage/dummy.cache.js'
import { MemoryCache } from '../services/storage/memory.cache.js'
import { CacheExpiredError } from '../services/storage/types.js'
import { salvage } from './salvage.js'

/**
 * ApiConfig
 * ---
 *
 * The general config used to create an `Apimo` client. The client wraps the
 * orval-generated API client (see `src/generated`) and layers on the
 * cross-cutting concerns the generated code is agnostic about: authentication,
 * rate-limiting, retries and runtime response validation (via the generated Zod
 * schemas).
 */
export interface AdditionalConfig {
  /** Base URL for API access, optionally with a path prefix. Defaults to "https://api.apimo.pro". */
  baseUrl: string
  /** Default language used when none is provided. Translates to "culture" in the API. */
  culture: ApiCulture
  /** Automatic retry configuration for transient failures (429, 5xx, network errors). */
  retry: RetryConfig
  /**
   * Maximum duration of each request attempt in milliseconds. Defaults to 30000.
   * `0` disables the timeout.
   */
  timeoutMs: number
  /** Catalog caching configuration. */
  catalogs: {
    cache: {
      /** Whether to cache catalog entries. `false` disables caching entirely. */
      active: boolean
      /** Where catalog entries are stored. */
      adapter: ApiCacheAdapter
    }
  }
  /**
   * How to handle a response that fails runtime (Zod) validation.
   *
   * The generated schemas mirror Apimo's published OpenAPI spec, which drifts
   * from what the API actually returns. The schemas are loosened to tolerate
   * the known divergences, but unforeseen drift should not hard-crash a caller.
   *
   * - `'error'` — throw {@link ApiResponseValidationError} (strictest).
   * - `'warn'`  — log the issues and return the list items and top-level fields
   *   that failed as the API sent them, and the rest validated (default).
   * - `'off'`   — skip validation entirely.
   */
  validateResponse: 'error' | 'warn' | 'off'
}

export const DEFAULT_BASE_URL = 'https://api.apimo.pro'

/** Longest delay supported by timers; longer ones fire immediately. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/** Options accepted by every method that sends a request. */
export interface RequestOptions {
  /** Cancels the request, including pending retries. The call rejects with the signal's reason. */
  signal?: AbortSignal
}

/**
 * The default config. It has no cache adapter, because each client creates its
 * own `MemoryCache` unless one is provided.
 */
export const DEFAULT_ADDITIONAL_CONFIG: Omit<AdditionalConfig, 'catalogs'> & { catalogs: { cache: { active: boolean } } } = {
  baseUrl: DEFAULT_BASE_URL,
  culture: 'en',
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
    },
  },
  validateResponse: 'warn',
}

export class Apimo {
  readonly config: AdditionalConfig
  readonly cache: ApiCacheAdapter
  readonly limiter: Bottleneck
  private readonly authHeader: string
  /** Catalog requests in progress, so that concurrent cache misses share one request. */
  private readonly pendingCatalogs = new Map<string, Promise<CatalogEntry[]>>()

  constructor(
    // The site identifier, in a string of numbers format. You can request yours by contacting Apimo.net customer service.
    provider: string,
    // The secret token for API authentication
    token: string,
    // Additional config, to tweak how the API is handled
    config: DeepPartial<AdditionalConfig> = {},
  ) {
    if (!provider || provider.trim() === '') {
      throw new ApiConfigurationError('provider must be a non-empty string.')
    }
    if (!token || token.trim() === '') {
      throw new ApiConfigurationError('token must be a non-empty string.')
    }

    // An option explicitly set to `undefined` keeps its default.
    const merged = mergeAndCompare(
      (defaultValue, value) => value === undefined
        ? defaultValue
        : value,
      DEFAULT_ADDITIONAL_CONFIG,
      config,
    ) as AdditionalConfig
    // The merge can return the nested default objects themselves, so build new ones
    // rather than assigning the adapter to them.
    const { cache } = merged.catalogs
    this.config = {
      ...merged,
      catalogs: {
        ...merged.catalogs,
        cache: { ...cache, adapter: cache.adapter ?? new MemoryCache() },
      },
    }

    if (!this.config.baseUrl || this.config.baseUrl.trim() === '') {
      throw new ApiConfigurationError('baseUrl must be a non-empty string.')
    }
    try {
      // eslint-disable-next-line no-new
      new URL(this.config.baseUrl)
    }
    catch {
      throw new ApiConfigurationError(`baseUrl "${this.config.baseUrl}" is not a valid URL.`)
    }

    const { timeoutMs } = this.config
    if (!(timeoutMs >= 0 && timeoutMs <= MAX_TIMEOUT_MS)) {
      throw new ApiConfigurationError(`timeoutMs must be a number between 0 and ${MAX_TIMEOUT_MS}.`)
    }

    this.authHeader = `Basic ${btoa(`${provider}:${token}`)}`
    this.cache = this.config.catalogs.cache.active
      ? this.config.catalogs.cache.adapter
      : new DummyCache()
    this.limiter = new Bottleneck({
      reservoir: 10,
      reservoirRefreshAmount: 10,
      reservoirRefreshInterval: 1000,
    })
  }

  // ---------------------------------------------------------------------------
  // Endpoints
  // ---------------------------------------------------------------------------

  /** Retrieve the list of available catalogs. */
  public async fetchCatalogs(options?: RequestOptions) {
    const response = await this.run(() => listCatalogs(options))
    return this.parse(ListCatalogsResponse, response, '/catalogs')
  }

  /** Retrieve the entries of a single catalog (e.g. `property_type`). */
  public async fetchCatalog(catalogName: CatalogName, options?: Pick<ApiSearchParams, 'culture'> & RequestOptions) {
    const params: GetCatalogParams = { culture: options?.culture ?? this.config.culture }
    const response = await this.run(() => getCatalog(encodeURIComponent(catalogName), params, { signal: options?.signal }))
    return this.parse(GetCatalogResponse, response, `/catalogs/${catalogName}`)
  }

  /** Retrieve the agencies (business units) reachable with the current credentials. */
  public async fetchAgencies(params?: ListAgenciesParams, options?: RequestOptions) {
    const response = await this.run(() => listAgencies(params, options))
    return this.parse(ListAgenciesResponse, response, '/agencies')
  }

  /** Retrieve the paginated list of properties for an agency. */
  public async fetchProperties(agencyId: number, params?: ListPropertiesParams, options?: RequestOptions) {
    const response = await this.run(() => listProperties(agencyId, params, options))
    return this.parse(ListPropertiesResponse, response, `/agencies/${agencyId}/properties`)
  }

  /** Retrieve the users (negotiators) of an agency. */
  public async fetchUsers(agencyId: number, options?: RequestOptions) {
    const response = await this.run(() => listUsers(agencyId, options))
    return this.parse(ListUsersResponse, response, `/agencies/${agencyId}/users`)
  }

  // ---------------------------------------------------------------------------
  // Catalog cache helpers
  // ---------------------------------------------------------------------------

  /**
   * Fetches a catalog from the API and stores it in the cache. Returns its
   * entries, or the name of a single entry when `id` is given.
   */
  public async populateCache(catalogName: CatalogName, culture: ApiCulture): Promise<CatalogEntry[]>
  public async populateCache(catalogName: CatalogName, culture: ApiCulture, id: number): Promise<CatalogEntryName | null>
  public async populateCache(catalogName: CatalogName, culture: ApiCulture, id?: number): Promise<CatalogEntry[] | CatalogEntryName | null> {
    const key = `${catalogName}.${culture}`
    let pending = this.pendingCatalogs.get(key)
    if (!pending) {
      pending = this.loadCatalog(catalogName, culture).finally(() => this.pendingCatalogs.delete(key))
      this.pendingCatalogs.set(key, pending)
    }
    const entries = await pending

    if (id === undefined) {
      // Copied because concurrent callers share the same result.
      return entries.map(entry => ({ ...entry }))
    }
    const found = entries.find(entry => entry.id === id)
    return found
      ? { name: found.name, namePlural: found.name_plurial }
      : null
  }

  /** Returns a catalog's entries, populating the cache from the API on a miss. */
  public async getCatalogEntries(catalogName: CatalogName, options?: Pick<ApiSearchParams, 'culture'>): Promise<CatalogEntry[]> {
    const culture = options?.culture ?? this.config.culture
    try {
      return await this.cache.getEntries(catalogName, culture)
    }
    catch (e) {
      if (!(e instanceof CacheExpiredError)) {
        throw e
      }
    }

    const entries = await this.populateCache(catalogName, culture)
    try {
      // Read back so that a miss returns the same shape as a hit.
      return await this.cache.getEntries(catalogName, culture)
    }
    catch (e) {
      if (e instanceof CacheExpiredError) {
        // The adapter does not retain entries, e.g. `DummyCache`.
        return entries
      }
      throw e
    }
  }

  /** Resolves a single catalog entry id to its localized name, using the cache. */
  public async getCatalogEntry(catalogName: CatalogName, id: number, options?: Pick<ApiSearchParams, 'culture'>): Promise<CatalogEntryName | null> {
    const culture = options?.culture ?? this.config.culture
    try {
      return await this.cache.getEntry(catalogName, culture, id)
    }
    catch (e) {
      if (e instanceof CacheExpiredError) {
        return this.populateCache(catalogName, culture, id)
      }
      throw e
    }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** Fetches a catalog and writes it to the cache. */
  private async loadCatalog(catalogName: CatalogName, culture: ApiCulture): Promise<CatalogEntry[]> {
    const catalog = await this.fetchCatalog(catalogName, { culture })
    const entries: CatalogEntry[] = catalog
      .filter((entry): entry is typeof entry & { id: number, name: string } => entry.id != null && entry.name != null)
      .map(entry => ({
        id: entry.id,
        name: entry.name,
        name_plurial: entry.name_plurial ?? undefined,
        culture: entry.culture ?? undefined,
      }))

    await this.cache.setEntries(catalogName, culture, entries)
    return entries
  }

  /** Per-instance context handed to the generated client's custom mutator. */
  private get requestContext(): ApimoRequestContext {
    return {
      baseUrl: this.config.baseUrl,
      authHeader: this.authHeader,
      limiter: this.limiter,
      retry: this.config.retry,
      timeoutMs: this.config.timeoutMs,
    }
  }

  /** Runs a generated client call within this instance's request context. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    return apimoRequestContext.run(this.requestContext, fn)
  }

  /**
   * Validates a response body against a generated Zod schema.
   *
   * Behaviour on failure depends on {@link AdditionalConfig.validateResponse};
   * see that field for the rationale (spec drift). `'warn'` and `'off'` never
   * throw, so a caller is never hard-crashed by spec divergence.
   */
  private parse<S extends z.ZodTypeAny>(schema: S, response: { data: unknown }, label: string): z.infer<S> {
    if (this.config.validateResponse === 'off') {
      return response.data as z.infer<S>
    }

    const result = schema.safeParse(response.data)
    if (result.success) {
      return result.data
    }

    if (this.config.validateResponse === 'error') {
      throw new ApiResponseValidationError(label, result.error)
    }

    // 'warn': surface the divergence, but keep whatever part of the data is valid.
    console.warn(new ApiResponseValidationError(label, result.error).message)
    return salvage(schema, response.data, result.error) as z.infer<S>
  }
}

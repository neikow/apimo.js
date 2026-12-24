import type { CatalogName } from '../../consts/catalogs.js'
import type { ApiCulture } from '../../consts/languages.js'
import type { CatalogEntry } from '../../schemas/common.js'
import { ApimoError } from '../../errors/index.js'

export interface CatalogEntryName {
  name: string
  namePlural: string | undefined
}

export interface ApiCacheAdapter {
  setEntries: (catalogName: CatalogName, culture: ApiCulture, entries: CatalogEntry[]) => Promise<void>
  getEntry: (catalogName: CatalogName, culture: ApiCulture, id: number) => Promise<CatalogEntryName | null>
  getEntries: (catalogName: CatalogName, culture: ApiCulture) => Promise<CatalogEntry[]>
}

/**
 * Thrown by a cache adapter when a catalog is absent, expired or unreadable.
 * The client reacts by fetching the catalog from the API again.
 */
export class CacheExpiredError extends ApimoError {
  constructor(message = 'The catalog is missing from the cache or has expired.') {
    super(message)
  }
}

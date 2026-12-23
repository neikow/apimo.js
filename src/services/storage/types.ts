import type { CatalogName } from '../../consts/catalogs.js'
import type { ApiCulture } from '../../consts/languages.js'
import type { CatalogEntry } from '../../schemas/common.js'

export interface CatalogEntryName {
  name: string
  namePlural: string | undefined
}

export interface ApiCacheAdapter {
  setEntries: (catalogName: CatalogName, culture: ApiCulture, entries: CatalogEntry[]) => Promise<void>
  getEntry: (catalogName: CatalogName, culture: ApiCulture, id: number) => Promise<CatalogEntryName | null>
  getEntries: (catalogName: CatalogName, culture: ApiCulture) => Promise<CatalogEntry[]>
}

export class CacheExpiredError extends Error {
}

import type { CatalogName } from '../../consts/catalogs.js'
import type { ApiCulture } from '../../consts/languages.js'
import type { CatalogEntry } from '../../schemas/common.js'
import type { ApiCacheAdapter, CatalogEntryName } from './types.js'
import { CacheExpiredError } from './types.js'

export class DummyCache implements ApiCacheAdapter {
  constructor() {
  }

  async getEntries(_catalogName: CatalogName, _culture: ApiCulture): Promise<CatalogEntry[]> {
    throw new CacheExpiredError()
  }

  async setEntries(_catalogName: CatalogName, _culture: ApiCulture, _entries: CatalogEntry[]): Promise<void> {
  }

  async getEntry(_catalogName: CatalogName, _culture: ApiCulture, _id: number): Promise<CatalogEntryName | null> {
    throw new CacheExpiredError()
  }
}

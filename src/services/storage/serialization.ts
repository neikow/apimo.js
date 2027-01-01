import type { CatalogEntry } from '../../schemas/common.js'
import type { CatalogEntryName } from './types.js'
import { CacheExpiredError } from './types.js'

export const MS_IN_ONE_WEEK = 7 * 24 * 60 * 60 * 1000

/** Catalog names by entry id. */
export interface SerializedEntries { [id: string]: CatalogEntryName | undefined }

interface SerializedCatalog {
  timestamp: number
  cache: SerializedEntries
}

function isSerializedCatalog(value: unknown): value is SerializedCatalog {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { timestamp, cache } = value as Partial<SerializedCatalog>
  return typeof timestamp === 'number' && typeof cache === 'object' && cache !== null
}

/** Serializes a catalog along with the current time, from which its expiry is computed. */
export function serializeCatalog(entries: CatalogEntry[]): string {
  const cache = Object.fromEntries(
    entries.map<[string, CatalogEntryName]>(({ id, name, name_plurial }) => [
      id.toString(),
      {
        name,
        namePlural: name_plurial,
      },
    ]),
  )
  return JSON.stringify({
    timestamp: Date.now(),
    cache,
  })
}

/** Reads a serialized catalog. Corrupt data counts as a miss, so that it gets rewritten. */
export function deserializeCatalog(data: string, cacheExpirationMs: number): SerializedEntries {
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  }
  catch {
    throw new CacheExpiredError('The cached catalog is not valid JSON.')
  }
  if (!isSerializedCatalog(parsed)) {
    throw new CacheExpiredError('The cached catalog does not have the expected shape.')
  }
  if (parsed.timestamp + cacheExpirationMs < Date.now()) {
    throw new CacheExpiredError()
  }
  return parsed.cache
}

export function toCatalogEntries(cache: SerializedEntries): CatalogEntry[] {
  return Object.entries(cache).map(([id, entry]) => ({
    id: Number.parseInt(id, 10),
    name: entry?.name ?? 'missing',
    name_plurial: entry?.namePlural,
  }))
}

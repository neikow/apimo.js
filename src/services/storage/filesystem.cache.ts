import type { CatalogName } from '../../consts/catalogs.js'
import type { ApiCulture } from '../../consts/languages.js'
import type { CatalogEntry } from '../../schemas/common.js'
import type { ApiCacheAdapter, CatalogEntryName } from './types.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { CacheExpiredError } from './types.js'

const DEFAULT_FILESYSTEM_CACHE_LOCATION = './cache/catalogs'
const MS_IN_ONE_WEEK = 7 * 24 * 60 * 60 * 1000

interface CacheFile {
  timestamp: number
  cache: { [id: string]: CatalogEntryName | undefined }
}

function isCacheFile(value: unknown): value is CacheFile {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { timestamp, cache } = value as Partial<CacheFile>
  return typeof timestamp === 'number' && typeof cache === 'object' && cache !== null
}

/** Codes Windows reports when the destination of a rename is open elsewhere. */
const FILE_IN_USE_CODES = new Set(['EACCES', 'EBUSY', 'EPERM'])
const RENAME_ATTEMPTS = 6
const RENAME_INITIAL_DELAY_MS = 10

/** Renames a file over another, waiting briefly for readers to close it. */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    }
    catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (attempt >= RENAME_ATTEMPTS || !code || !FILE_IN_USE_CODES.has(code)) {
        throw error
      }
      await setTimeout(RENAME_INITIAL_DELAY_MS * 2 ** (attempt - 1))
    }
  }
}

export class FilesystemCache implements ApiCacheAdapter {
  private readonly path: string
  private readonly cacheExpirationMs: number

  constructor(settings?: { path?: string, cacheExpirationMs?: number }) {
    this.path = settings?.path ?? DEFAULT_FILESYSTEM_CACHE_LOCATION
    this.cacheExpirationMs = settings?.cacheExpirationMs ?? MS_IN_ONE_WEEK

    mkdirSync(this.path, { recursive: true })
  }

  async setEntries(catalogName: CatalogName, culture: ApiCulture, entries: CatalogEntry[]): Promise<void> {
    const filePath = this.getCacheFilePath(catalogName, culture)
    const formattedEntries = Object.fromEntries(
      entries.map<[
        string,
        CatalogEntryName,
      ]>(({ id, name, name_plurial }) => [id.toString(), {
        name,
        namePlural: name_plurial,
      }]),
    )
    const dump = JSON.stringify({
      timestamp: Date.now(),
      cache: formattedEntries,
    })
    // Write to a temporary file, then rename it, so that concurrent readers never
    // see a partially written file.
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, dump)
      await replaceFile(temporaryPath, filePath)
    }
    catch (error) {
      await rm(temporaryPath, { force: true })
      throw error
    }
  }

  async readFileOrThrow(filePath: string): Promise<string> {
    try {
      return await readFile(filePath, 'utf-8')
    }
    catch {
      throw new CacheExpiredError()
    }
  }

  async getEntry(catalogName: CatalogName, culture: ApiCulture, id: number): Promise<CatalogEntryName | null> {
    const { cache } = await this.readCacheFile(catalogName, culture)
    return cache[id.toString()] ?? null
  }

  async getEntries(catalogName: CatalogName, culture: ApiCulture): Promise<CatalogEntry[]> {
    const { cache } = await this.readCacheFile(catalogName, culture)
    return Object.entries(cache).map(([id, entry]) => ({
      id: Number.parseInt(id, 10),
      name: entry?.name ?? 'missing',
      name_plurial: entry?.namePlural,
    }))
  }

  /** Reads a cache file. Corrupt files count as a miss, so that they get rewritten. */
  private async readCacheFile(catalogName: CatalogName, culture: ApiCulture): Promise<CacheFile> {
    const data = await this.readFileOrThrow(this.getCacheFilePath(catalogName, culture))

    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    }
    catch {
      throw new CacheExpiredError('The cache file is not valid JSON.')
    }
    if (!isCacheFile(parsed)) {
      throw new CacheExpiredError('The cache file does not have the expected shape.')
    }
    if (parsed.timestamp + this.cacheExpirationMs < Date.now()) {
      throw new CacheExpiredError()
    }
    return parsed
  }

  private getCacheFilePath(catalogName: CatalogName, culture: ApiCulture) {
    return path.join(this.path, this.getCacheFileName(catalogName, culture))
  }

  private getCacheFileName(catalogName: CatalogName, culture: ApiCulture) {
    // Encoded because any string is a valid catalog name, including one with slashes.
    return `${encodeURIComponent(catalogName)}-${culture}.json`
  }
}

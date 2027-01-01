import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FilesystemCache } from './filesystem.cache.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...original,
    rename: vi.fn(original.rename),
  }
})

const ENTRIES = [
  { id: 1, name: 'Item 1' },
]

function fileError(code: string) {
  return Object.assign(new Error(code), { code })
}

// Windows refuses to replace a file that another process has open.
describe('filesystemCache when the cache file cannot be replaced', () => {
  let directory: string
  let cache: FilesystemCache

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'apimo-cache-'))
    cache = new FilesystemCache({ path: directory })
    vi.mocked(rename).mockClear()
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])('retries after %s', async (code) => {
    vi.mocked(rename).mockRejectedValueOnce(fileError(code)).mockRejectedValueOnce(fileError(code))

    await cache.setEntries('tags', 'en', ENTRIES)

    expect(rename).toHaveBeenCalledTimes(3)
    expect(await cache.getEntry('tags', 'en', 1)).toEqual({ name: 'Item 1' })
  })

  it('does not retry other errors, and removes the temporary file', async () => {
    vi.mocked(rename).mockRejectedValueOnce(fileError('ENOSPC'))

    await expect(cache.setEntries('tags', 'en', ENTRIES)).rejects.toMatchObject({ code: 'ENOSPC' })

    expect(rename).toHaveBeenCalledTimes(1)
    expect(readdirSync(directory)).toEqual([])
  })
})

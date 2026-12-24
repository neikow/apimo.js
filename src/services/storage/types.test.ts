import { describe, expect, it } from 'vitest'
import { ApimoError } from '../../errors/index.js'
import { CacheExpiredError } from './types.js'

describe('cacheExpiredError', () => {
  it('is an ApimoError with a name and a message', () => {
    const error = new CacheExpiredError()
    expect(error).toBeInstanceOf(ApimoError)
    expect(error.name).toBe('CacheExpiredError')
    expect(error.message).not.toBe('')
  })
})

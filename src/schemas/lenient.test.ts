import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { lenientBoolean, lenientNumber, lenientString } from './lenient.js'

const FAILS = Symbol('fails')

function parse(schema: z.ZodType, value: unknown) {
  const result = schema.safeParse(value)
  return result.success ? result.data : FAILS
}

describe('lenient scalars', () => {
  it.each([
    [3, 3],
    ['3', 3],
    [' -1.5 ', -1.5],
    ['', null],
    [null, null],
    [undefined, undefined],
    ['abc', FAILS],
    [{}, FAILS],
    [[], FAILS],
  ])('number: %j', (input, expected) => {
    expect(parse(lenientNumber(z.number().nullable()).nullish(), input)).toEqual(expected)
  })

  it.each([
    [true, true],
    ['true', true],
    ['1', true],
    [1, true],
    ['false', false],
    ['0', false],
    [0, false],
    ['', null],
    [null, null],
    ['maybe', FAILS],
    [{}, FAILS],
  ])('boolean: %j', (input, expected) => {
    expect(parse(lenientBoolean(z.boolean().nullable()).nullish(), input)).toEqual(expected)
  })

  it.each([
    ['a', 'a'],
    ['', ''],
    [12, '12'],
    [null, null],
    [
      { a: 1 },
      FAILS,
    ],
  ])('string: %j', (input, expected) => {
    expect(parse(lenientString(z.string()).nullish(), input)).toEqual(expected)
  })

  it('rejects an empty string for a required number', () => {
    expect(parse(lenientNumber(z.number()), '')).toBe(FAILS)
  })

  it('leaves missing object keys out', () => {
    const schema = z.object({
      rooms: lenientNumber(z.number().nullable()).nullish(),
    })
    expect(schema.parse({})).toStrictEqual({})
  })
})

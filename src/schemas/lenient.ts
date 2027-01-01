import { z } from 'zod'

/**
 * Scalar helpers used by the generated Zod schemas (`scripts/lenient-zod.mjs`
 * rewrites orval's output to call them).
 *
 * The API is loose about how it represents scalars, e.g. `"3"` for `3`. These
 * helpers convert only unambiguous representations. Unlike `z.coerce.*`, which
 * applies JavaScript casting, they never turn `"false"` into `true`, `""` into
 * `0`, or an object into `"[object Object]"`: anything they do not recognise is
 * passed on unchanged and rejected by the wrapped schema.
 */

function toNumber(value: unknown): unknown {
  if (typeof value === 'boolean') {
    return Number(value)
  }
  if (typeof value !== 'string') {
    return value
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isNaN(parsed)
    ? value
    : parsed
}

function toBoolean(value: unknown): unknown {
  if (typeof value === 'number') {
    return value !== 0
  }
  if (typeof value !== 'string') {
    return value
  }
  switch (value.trim().toLowerCase()) {
    case '': return null
    case '0':
    case 'false': return false
    case '1':
    case 'true': return true
    default: return value
  }
}

function toText(value: unknown): unknown {
  return typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : value
}

/** Accepts numeric strings; `""` becomes `null`. */
export function lenientNumber<S extends z.ZodType>(schema: S) {
  return z.preprocess(toNumber, schema)
}

/** Accepts numbers and `"0"` / `"1"` / `"false"` / `"true"`; `""` becomes `null`. */
export function lenientBoolean<S extends z.ZodType>(schema: S) {
  return z.preprocess(toBoolean, schema)
}

/** Accepts numbers and booleans. */
export function lenientString<S extends z.ZodType>(schema: S) {
  return z.preprocess(toText, schema)
}

import type { z } from 'zod'

type Dropped = Set<number>

function withoutItems(items: unknown[], dropped: Dropped): unknown[] {
  return items.filter((_, index) => !dropped.has(index))
}

/** Puts the raw version of every dropped item back at its original position. */
function restoreItems(raw: unknown[], parsed: unknown[], dropped: Dropped): unknown[] {
  let next = 0
  return raw.map((item, index) => dropped.has(index)
    ? item
    : parsed[next++])
}

/**
 * Applies `schema` to the valid parts of a payload that failed validation.
 *
 * List items and top-level fields named by `error` are set aside, the rest is
 * parsed, then the raw values are put back in place. One bad list item
 * therefore keeps its raw shape without affecting its siblings.
 *
 * Returns the raw payload when nothing can be isolated.
 */
export function salvage(schema: z.ZodType, data: unknown, error: z.ZodError): unknown {
  if (Array.isArray(data)) {
    const dropped: Dropped = new Set()
    for (const { path } of error.issues) {
      if (typeof path[0] !== 'number') {
        return data
      }
      dropped.add(path[0])
    }
    const result = schema.safeParse(withoutItems(data, dropped))
    return result.success
      ? restoreItems(data, result.data as unknown[], dropped)
      : data
  }

  if (typeof data !== 'object' || data === null) {
    return data
  }

  const raw = data as Record<string, unknown>
  const droppedItems = new Map<string, Dropped>()
  const droppedFields = new Set<string>()
  for (const { path: [field, index] } of error.issues) {
    if (typeof field !== 'string') {
      return data
    }
    if (typeof index === 'number' && Array.isArray(raw[field])) {
      droppedItems.set(field, (droppedItems.get(field) ?? new Set()).add(index))
    }
    else {
      droppedFields.add(field)
    }
  }

  const candidate = { ...raw }
  for (const [field, dropped] of droppedItems) {
    candidate[field] = withoutItems(raw[field] as unknown[], dropped)
  }
  for (const field of droppedFields) {
    delete candidate[field]
  }

  const result = schema.safeParse(candidate)
  if (!result.success) {
    return data
  }

  const output = { ...result.data as Record<string, unknown> }
  for (const [field, dropped] of droppedItems) {
    if (!droppedFields.has(field)) {
      output[field] = restoreItems(raw[field] as unknown[], output[field] as unknown[], dropped)
    }
  }
  for (const field of droppedFields) {
    if (field in raw) {
      output[field] = raw[field]
    }
  }
  return output
}

/**
 * Post-processes the orval-generated Zod schemas to tolerate what the live
 * Apimo API actually returns, which the vendored OpenAPI spec does not describe
 * faithfully. Run automatically after `orval` by the `gen:api` script.
 *
 * The spec is stricter than reality on three axes; each is loosened here:
 *
 *  1. Dates. The spec types date fields as `date-time`, so orval emits
 *     `zod.iso.datetime(...)` / `zod.iso.date()`. The API returns
 *     `YYYY-MM-DD HH:MM:SS` (no `T`, no offset) — see the field descriptions,
 *     which literally document that format. We treat dates as plain strings.
 *
 *  2. Scalar types. The API serialises numbers as strings (and a few strings,
 *     e.g. `reference`, as numbers). Scalars are wrapped in the helpers from
 *     `src/schemas/lenient.ts`, which convert unambiguous representations only.
 *     Numeric enums (unions of literals) become plain numbers, because the API
 *     returns values the spec does not list.
 *
 *  3. Nullability. The spec marks fields optional but not nullable, while the
 *     API sends `null` for "no value". Every `.optional()` becomes `.nullish()`
 *     so `null` is accepted and preserved as `null` (not coerced to `0`/`""`).
 *     Optional numbers and booleans also accept `""`, which becomes `null`.
 *
 * It also adds the `.js` extensions that Node's ESM resolution requires to the
 * relative imports of all generated files.
 *
 * The transform is deterministic and idempotent against a fresh orval run, so
 * regenerating (`yarn gen:api`) always reproduces the committed output.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GENERATED_DIR = fileURLToPath(new URL('../src/generated', import.meta.url))
const ZOD_FILE = join(GENERATED_DIR, 'zod/apimo.zod.ts')

const ZOD_IMPORT = `import * as zod from 'zod';`
const HELPERS_IMPORT = `import { lenientBoolean, lenientNumber, lenientString } from '../../schemas/lenient.js';`

/** Matches the constraints orval chains onto a number, e.g. `.min(1).max(limit)`. */
const NUMBER = /zod\.number\(\)((?:\.(?:min|max|gt|gte|lt|lte|multipleOf)\([^()]*\))*)/

const TRANSFORMS = [
  // 1. Dates → lenient strings (API format is not ISO 8601).
  [/zod\.iso\.datetime\([^)]*\)/g, 'zod.string()'],
  [/zod\.iso\.date\(\)/g, 'zod.string()'],
  // Loosen branded string formats the API does not strictly honour.
  [/zod\.email\(\)/g, 'zod.string()'],
  [/zod\.url\(\)/g, 'zod.string()'],
  // 2. Numeric enums → numbers, so unlisted values don't fail.
  [/zod\.union\(\[zod\.literal\(-?\d+\)(?:,\s*zod\.literal\(-?\d+\))*\]\)/g, 'zod.number()'],
  // 3. Accept (and preserve) null wherever the spec only said "optional". The
  // inner `.nullable()` lets the helpers map `""` to null.
  // Fields the spec itself marks nullable come out of orval as `.nullish()` or
  // `.nullable()`.
  [
    new RegExp(`${NUMBER.source}\\.(?:optional|nullish)\\(\\)`, 'g'),
    'lenientNumber(zod.number()$1.nullable()).nullish()',
  ],
  [
    new RegExp(`(?<!lenientNumber\\()${NUMBER.source}\\.nullable\\(\\)`, 'g'),
    'lenientNumber(zod.number()$1.nullable())',
  ],
  [/zod\.boolean\(\)\.(?:optional|nullish)\(\)/g, 'lenientBoolean(zod.boolean().nullable()).nullish()'],
  [/(?<!lenientBoolean\()zod\.boolean\(\)\.nullable\(\)/g, 'lenientBoolean(zod.boolean().nullable())'],
  [/\.optional\(\)/g, '.nullish()'],
  // Wrap the remaining scalars (the lookbehind skips those wrapped above).
  [
    new RegExp(`(?<!lenientNumber\\()${NUMBER.source}`, 'g'),
    'lenientNumber(zod.number()$1)',
  ],
  [/(?<!lenientBoolean\()zod\.boolean\(\)/g, 'lenientBoolean(zod.boolean())'],
  [/(?<!lenientString\()zod\.string\(\)/g, 'lenientString(zod.string())'],
  // Import the helpers.
  [/^import \* as zod from 'zod';$(?!\nimport)/gm, `${ZOD_IMPORT}\n${HELPERS_IMPORT}`],
]

const original = readFileSync(ZOD_FILE, 'utf8')
let output = original

for (const [pattern, replacement] of TRANSFORMS) {
  const count = (output.match(pattern) ?? []).length
  output = output.replaceAll(pattern, replacement)
  console.info(`  ${pattern.source} → ${replacement}: ${count}`)
}

if (output !== original) {
  writeFileSync(ZOD_FILE, output)
  console.info('Patched src/generated/zod/apimo.zod.ts for live-API leniency.')
}
else {
  console.info('No changes applied (already lenient?).')
}

/** Resolves an extensionless relative specifier to the file Node would need. */
function withExtension(file, specifier) {
  if (specifier.endsWith('.js')) {
    return specifier
  }
  const target = resolve(dirname(file), specifier)
  const isDirectory = statSync(target, { throwIfNoEntry: false })?.isDirectory()
  return isDirectory
    ? `${specifier}/index.js`
    : `${specifier}.js`
}

let patched = 0
for (const entry of readdirSync(GENERATED_DIR, { recursive: true })) {
  if (!entry.endsWith('.ts')) {
    continue
  }
  const file = join(GENERATED_DIR, entry)
  const source = readFileSync(file, 'utf8')
  const result = source.replaceAll(
    /(\bfrom\s+)(['"])(\.{1,2}\/[^'"]+)\2/g,
    (_, from, quote, specifier) => `${from}${quote}${withExtension(file, specifier)}${quote}`,
  )
  if (result !== source) {
    writeFileSync(file, result)
    patched++
  }
}
console.info(`Added import extensions in ${patched} generated files.`)

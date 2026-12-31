# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 3.0.1 — 2026-12-31

### Security

- The minimum `zod` version is now 4.6.6. Earlier versions can exhaust memory
  while validating oversized constrained collections
  ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).

## 3.0.0 — 2026-12-24 (BREAKING)

### Changed

- **BREAKING:** Node.js 24 or later is now required (`engines.node`). CI tests
  Node 24 and 26; Node 20 and 22 are no longer supported.
- **BREAKING:** The package is now declared as an ES module. `require('apimo.js')`
  still works, through Node's support for requiring ES modules.
- **BREAKING:** `DEFAULT_ADDITIONAL_CONFIG` no longer contains a cache adapter.
  Each client creates its own `MemoryCache` instead of sharing one.
- **BREAKING (types):** Numeric enum fields such as `type` and `subtype` are
  typed as `number` in the results of `fetch*` methods.
- With `validateResponse: 'warn'`, only the list items and top-level fields that
  fail validation are returned raw. Previously the whole payload was.
- `CatalogName` accepts any string and still suggests the known names.
- `populateCache` returns the fetched entries when called without an `id`.

### Added

- `RedisCache`, a cache adapter that takes an existing `redis` or `ioredis` client.
- `timeoutMs` config (default 30 s per attempt) and `ApiTimeoutError`.
- `signal` option on the `fetch*` methods, to cancel a request and its retries.
- `retry.maxRetryAfterMs` config (default 60 s) and
  `ApiRateLimitError.retryAfterMs`.
- `ApiResponseParseError`, for successful responses that are not valid JSON.

### Fixed

- The package can be imported in Node without a bundler. 2.0.1 failed with
  `ERR_MODULE_NOT_FOUND`.
- `getCatalogEntries()` no longer throws `CacheExpiredError` when caching is
  disabled.
- Unlisted or stringified enum values no longer fail validation.
- `"false"` and `"0"` are read as `false`, `""` as `null` for optional numbers and
  booleans, and objects are no longer converted to `"[object Object]"`.
- `FilesystemCache` writes files atomically, and refetches corrupt ones.
- Concurrent lookups of the same uncached catalog share one request.
- HTTP 429 retries respect the `Retry-After` header.
- Responses that are not valid JSON are no longer retried or reported as network
  failures.
- A path in `baseUrl` is no longer dropped.
- `CacheExpiredError` extends `ApimoError`.

## 2.0.1 — 2026-06-26

Fixes runtime response-validation crashes caused by the vendored OpenAPI spec
being stricter than what the live Apimo API actually returns. `fetchProperties`
(and the other `fetch*` methods) previously threw `ApiResponseValidationError`
on real payloads, e.g.:

```
[properties.0.reference]  Invalid input: expected string, received number
[properties.0.user.id]    Invalid input: expected number, received string
[properties.0.ranking]    Invalid input: expected number, received null
[properties.0.created_at] Invalid ISO datetime
```

### Fixed

- **Generated Zod schemas are now loosened to match reality.** A post-codegen
  step (`scripts/lenient-zod.mjs`, wired into `yarn gen:api`) rewrites the
  generated schemas to:
  - treat date fields as plain strings — the API returns
    `YYYY-MM-DD HH:MM:SS`, not ISO 8601 (the field descriptions already
    document this format);
  - coerce `number` / `string` / `boolean` scalars, so the API serialising a
    number as a string (or `reference` as a number) no longer fails;
  - accept `null` wherever the spec only marked a field optional
    (`.optional()` → `.nullish()`), preserving `null` rather than coercing it
    to `0` / `""`.

### Added

- **`validateResponse` config** (`'error' | 'warn' | 'off'`, default `'warn'`).
  Controls what happens when a response still fails validation despite the
  loosened schemas — so future spec drift degrades to a logged warning and the
  raw payload, instead of hard-crashing a sync. Pass `'error'` to restore the
  strict 2.0.0 behaviour, or `'off'` to skip validation entirely.

## 2.0.0 — 2026-06-26 (BREAKING)

Apimo published an official **OpenAPI 3 specification**. This library now
**generates its HTTP client and runtime validation schemas from that spec**
(using [orval](https://orval.dev)) instead of maintaining hand-written Zod
schemas. The spec is vendored at `openapi/apimo-api3-en.yaml` and regenerated
with `yarn gen:api`.

This is a breaking change. Read the **Migration guide** below before upgrading a
project that depends on this package.

### Fixed

- **Production validation crash on `fetchProperties`.** Responses failed with:

  ```
  [properties.0.user.firstname] Invalid input: expected string, received undefined
  [properties.0.user.lastname]  Invalid input: expected string, received undefined
  [properties.0.user.language]  Invalid input: expected string, received undefined
  [properties.0.user.group]     Invalid input: expected number, received NaN
  [properties.0.user.email]     Invalid input: expected string, received undefined
  ```

  The old hand-written schema required these `user` fields. The OpenAPI spec
  defines **no `required` list** on the `User` object, so every field is now
  optional and a property whose negotiator omits these fields parses correctly.
  A regression test covers this (`src/core/api.test.ts`).

### Added

- Generated API client and Zod schemas under `src/generated/` (do not edit by hand).
- `orval.config.ts` and the vendored spec `openapi/apimo-api3-en.yaml`.
- `yarn gen:api` script to regenerate the client from the spec.
- `Apimo.fetchUsers(agencyId)` — lists an agency's users/negotiators.
- `Apimo.getCatalogEntry(catalogName, id, { culture })` — resolves a single
  catalog id to its localized `{ name, namePlural }` (cache-backed).
- Exported types `RetryConfig`, `BackoffStrategy`, `ApimoRequestContext`.

### Changed (breaking)

- **Response shapes now follow the OpenAPI spec**, and most fields are optional.
  For `fetchProperties` / `fetchAgencies` consumers specifically:
  - `property.user.*` is optional — null-guard before use.
  - **Catalog-backed fields are now raw numeric ids / enum literals, not
    `{ name, namePlural }` objects.** `type`, `subtype`, `category`, `step`,
    `status`, `condition`, `availability`, `heating`, `view`, etc. are numbers.
    Resolve human-readable names with `getCatalogEntry` / `getCatalogEntries`.
  - **Dates are ISO 8601 strings, not `Date` objects.** `created_at`,
    `updated_at`, `delivered_at`, … are strings now (the implicit
    `Converters.toDate` transform is gone). Wrap with `new Date(...)`.
  - `property.reference` is a `string` (per spec), previously a coerced number.
- **`Apimo` configuration changed:**
  - `catalogs.transform` is **removed** — the library no longer auto-translates
    catalog ids into names while parsing. `catalogs.cache` is unchanged.
  - `retry` keeps the same shape (`attempts`, `initialDelayMs`, `backoff`).
- **Removed the low-level `Apimo.fetch()` and `Apimo.get()` methods.** All HTTP
  now flows through the generated client and the custom mutator
  (`src/api/mutator.ts`), which preserves Basic auth, Bottleneck rate-limiting,
  retries/back-off, and the typed `Api*Error` mapping. Use the typed
  `fetch*` methods instead.
- **Type exports:** `ApimoProperty`, `ApimoUser`, `ApimoAgency` are retained as
  aliases of the generated `Property`, `User`, `Agency`. Several granular type
  aliases were re-pointed at generated equivalents
  (`ApimoPrice` → `PropertyPrice`, `ApimoComment` → `PropertyCommentsItem`,
  `ApimoPicture` → `PropertyPicturesItem`, …). `ApimoSurface`, `ApimoPlot`,
  `ApimoCity`, `ApimoPartner`, `ApimoRate` are removed — import the generated
  `Property*` types directly if needed.
- `culture` is only sent to catalog endpoints now (the spec does not define a
  `culture` query parameter on properties/agencies).

### Removed

- Hand-written schema files `src/schemas/property.ts`, `src/schemas/agency.ts`,
  `src/schemas/internal.ts`, and the transform plumbing from
  `src/schemas/common.ts` (`getUserSchema`, `CatalogTransformer`,
  `LocalizedCatalogTransformer`, `CatalogDefinition`, `NameIdPairSchema`,
  `CitySchema`).

### Migration guide (for downstream projects)

1. **Catalog names.** Anywhere you read `property.type.name` (etc.), resolve the
   id explicitly:
   ```ts
   const type = await api.getCatalogEntry('property_type', property.type, { culture: 'en' })
   // type?.name
   ```
   Catalog entries are still fetched once and cached (`getCatalogEntries`).

2. **Dates.** Replace direct `Date` usage with `new Date(value)`:
   ```ts
   const created = property.created_at ? new Date(property.created_at) : undefined
   ```

3. **Optional user fields.** Guard before use:
   ```ts
   const fullName = [property.user?.firstname, property.user?.lastname].filter(Boolean).join(' ')
   ```

4. **Config.** Drop `catalogs.transform`:
   ```diff
   - new Apimo(provider, token, { catalogs: { transform: { active: true } } })
   + new Apimo(provider, token)
   ```

5. **Low-level calls.** Replace any `api.get(...)` / `api.fetch(...)` usage with
   the typed methods (`fetchProperties`, `fetchAgencies`, `fetchCatalogs`,
   `fetchCatalog`, `fetchUsers`).

## 1.1.0

- Added database cache adapter.

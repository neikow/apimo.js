# Apimo.js

[![npm version](https://badge.fury.io/js/apimo.js.svg)](https://badge.fury.io/js/apimo.js)
[![CI](https://github.com/Neikow/apimo.js/actions/workflows/ci.yml/badge.svg)](https://github.com/Neikow/apimo.js/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Neikow/apimo.js/branch/main/graph/badge.svg)](https://codecov.io/gh/Neikow/apimo.js)

A TypeScript-first wrapper for the [Apimo API](https://apimo.net/en/api/webservice/) with catalog caching, automatic retries, rate limiting, and response validation for building custom real estate websites.

> **Note:** This library is in active development. No breaking changes are planned, but please pin your version in production.

## Features

- 🔷 **TypeScript-first** — Typed responses, checked at runtime with Zod. Mismatches are logged by default; see [Response validation](#response-validation)
- 📦 **Smart caching** — Memory, Filesystem, Redis, and Dummy cache adapters with automatic expiration
- 🔁 **Automatic retries** — Configurable retry strategy (exponential / linear / fixed back-off) for transient failures
- 🚦 **Rate limiting** — Built-in Bottleneck throttle to stay within Apimo's API limits
- 🌍 **Multi-language** — Catalog names in any language supported by Apimo, through `culture`
- 🏗️ **Endpoints** — Properties, agencies, users, and catalogs
- 🐛 **Developer-friendly errors** — Typed error classes with status codes, request URLs, and response bodies

## Installation

```bash
npm install apimo.js
# or
yarn add apimo.js
```

## Quick Start

```typescript
import { Apimo, MemoryCache } from 'apimo.js'

const api = new Apimo(
  'YOUR_PROVIDER_ID', // Numeric string — request from Apimo support
  'YOUR_API_TOKEN', // Secret token — request from Apimo support
  {
    culture: 'en',
    catalogs: {
      cache: {
        active: true,
        adapter: new MemoryCache()
      },
    },
  },
)

const { properties } = await api.fetchProperties(agencyId)
const { agencies } = await api.fetchAgencies()
```

## Configuration

### Full Config Reference

```typescript
const api = new Apimo(providerId, token, {
  // Base URL for API requests. Default: 'https://api.apimo.pro'
  // A path prefix is kept, e.g. 'https://proxy.example.com/apimo'.
  baseUrl: 'https://api.apimo.pro',

  // Default language for catalogs. Default: 'en'
  culture: 'en',

  // Maximum duration of each attempt in ms; 0 disables the timeout. Default: 30000
  timeoutMs: 30_000,

  catalogs: {
    cache: {
      // Enable catalog caching. Default: true
      active: true,
      // Cache implementation. Default: new MemoryCache()
      adapter: new MemoryCache(),
    },
  },

  retry: {
    // Total number of attempts (1 = no retries). Default: 3
    attempts: 3,
    // Delay in ms before the first retry. Default: 200
    initialDelayMs: 200,
    // Longest `Retry-After` delay to wait for on HTTP 429, in ms. Default: 60000
    maxRetryAfterMs: 60_000,
    // Back-off strategy: 'exponential' | 'linear' | 'fixed'. Default: 'exponential'
    backoff: 'exponential',
  },

  // What to do with a response that fails validation: 'error' | 'warn' | 'off'. Default: 'warn'
  validateResponse: 'warn',
})
```

### Cache Adapters

#### MemoryCache *(default)*

Stores catalog entries in process memory. Fast and zero-config. Data is lost when the process restarts.

```typescript
import { MemoryCache } from 'apimo.js'

const memoryCache = new MemoryCache({ cacheExpirationMs: 7 * 24 * 60 * 60 * 1000 }) // default: 1 week
```

#### FilesystemCache

Persists catalog entries to JSON files on disk. Survives restarts.

```typescript
import { FilesystemCache } from 'apimo.js'

const fsCache = new FilesystemCache({
  path: './cache/catalogs', // default
  cacheExpirationMs: 7 * 24 * 60 * 60 * 1000,
})
```

#### RedisCache

Stores catalog entries in Redis, to share them between instances or keep them across redeploys. It takes a client that you create and connect. Clients from [`redis`](https://www.npmjs.com/package/redis) and [`ioredis`](https://www.npmjs.com/package/ioredis) work, as does any object with compatible `get` and `set` methods. Neither package is a dependency of this library.

```typescript
import { RedisCache } from 'apimo.js'
import { createClient } from 'redis'

const client = createClient({ url: 'redis://localhost:6379' })
client.on('error', console.error)
await client.connect()

const redisCache = new RedisCache(client, {
  keyPrefix: 'apimo:catalogs:', // default
  cacheExpirationMs: 7 * 24 * 60 * 60 * 1000, // default: 1 week
})
```

There is one key per catalog and culture. Keys have no Redis TTL: expired catalogs are overwritten on the next lookup. Redis errors are thrown to the caller, not treated as a cache miss.

#### DummyCache

Disables caching entirely. Every catalog look-up hits the API directly.

```typescript
import { DummyCache } from 'apimo.js'

const dummyCache = new DummyCache()
```

## API Reference

### Properties

#### `fetchProperties(agencyId, options?)`

```typescript
const { total_items, properties, timestamp } = await api.fetchProperties(agencyId, {
  limit: 20,
  offset: 0,
})
```

### Agencies

#### `fetchAgencies(options?)`

```typescript
const { total_items, agencies } = await api.fetchAgencies({ limit: 10 })
```

### Users

#### `fetchUsers(agencyId, options?)`

Returns the users (negotiators) of an agency.

```typescript
const { users } = await api.fetchUsers(agencyId)
```

### Catalogs

#### `fetchCatalogs()`

Returns the list of all available catalog definitions.

```typescript
const catalogs = await api.fetchCatalogs()
```

#### `fetchCatalog(catalogName, options?)`

Fetches raw entries for a specific catalog.

```typescript
const entries = await api.fetchCatalog('property_type', { culture: 'en' })
```

#### `getCatalogEntries(catalogName, options?)`

Returns catalog entries, automatically populating the cache when empty or expired.

```typescript
const entries = await api.getCatalogEntries('property_category', { culture: 'fr' })
```

#### `getCatalogEntry(catalogName, id, options?)`

Resolves one catalog ID to `{ name, namePlural }`, or `null` if the catalog has no such ID. It uses the cache like `getCatalogEntries`.

```typescript
const type = await api.getCatalogEntry('property_type', 1, { culture: 'fr' })
```

## Resolving catalog IDs

Fields backed by a catalog, such as `type` or `category`, are returned as numeric IDs. Resolve them with `getCatalogEntry`:

```typescript
const { properties } = await api.fetchProperties(agencyId)

for (const property of properties ?? []) {
  const type = property.type == null
    ? null
    : await api.getCatalogEntry('property_type', property.type, { culture: 'fr' })

  console.log(property.id, type?.name)
}
```

Each catalog is requested once per culture, then served from the cache until it expires.

## Response validation

Responses are checked against schemas generated from Apimo's OpenAPI specification. `validateResponse` sets what happens when one does not match:

| Value | Behaviour |
|---|---|
| `'warn'` *(default)* | Logs the issues. List items and top-level fields that failed are returned as the API sent them, the rest validated |
| `'error'` | Throws `ApiResponseValidationError` |
| `'off'` | Skips validation and returns the response as is |

## Cancelling requests

The `fetch*` methods accept an `AbortSignal` in their last argument. Aborting it also cancels pending retries.

```typescript
const controller = new AbortController()
const promise = api.fetchProperties(agencyId, { limit: 20 }, { signal: controller.signal })
controller.abort()
```

## Error Handling

All errors thrown by the library extend `ApimoError`, so you can catch them selectively. The exception is a request cancelled with your own `AbortSignal`, which rejects with that signal's reason.

### Error Hierarchy

| Class | When thrown |
|---|---|
| `ApimoError` | Base class — catch-all |
| `ApiHttpError` | Any non-2xx HTTP response — has `.statusCode`, `.url`, `.responseBody` |
| `ApiBadRequestError` | HTTP 400 — malformed request |
| `ApiUnauthorizedError` | HTTP 401 — invalid credentials |
| `ApiForbiddenError` | HTTP 403 — insufficient permissions |
| `ApiNotFoundError` | HTTP 404 — resource does not exist |
| `ApiRateLimitError` | HTTP 429 — rate limit exceeded |
| `ApiServerError` | HTTP 5xx — Apimo server-side failure |
| `ApiResponseValidationError` | Response body doesn't match expected schema, with `validateResponse: 'error'` — has `.url`, `.zodError` |
| `ApiConfigurationError` | Invalid constructor arguments (empty credentials, bad `baseUrl`) |
| `ApiRetryExhaustedError` | All retry attempts failed — has `.attempts`, `.cause` |
| `ApiTimeoutError` | An attempt exceeded `timeoutMs` — has `.url`, `.timeoutMs` |
| `ApiResponseParseError` | A successful response is not valid JSON — has `.url`, `.statusCode`, `.bodyExcerpt` |
| `CacheExpiredError` | Thrown by cache adapters when a catalog is missing, expired or unreadable |

### Retry behaviour

Retries are applied automatically to **transient** errors (429, 5xx, network failures, timeouts). **Non-transient** errors (4xx except 429, invalid JSON, schema validation failures) are thrown immediately without retrying.

After a 429, the client waits at least as long as the `Retry-After` header asks. If that exceeds `retry.maxRetryAfterMs`, it gives up at once.

When all attempts are exhausted, `ApiRetryExhaustedError` is thrown. Its `.cause` property holds the underlying error from the last attempt.

```typescript
import {
  ApimoError,
  ApiResponseValidationError,
  ApiRetryExhaustedError,
  ApiServerError,
  ApiUnauthorizedError,
  CacheExpiredError,
} from 'apimo.js'

try {
  const { properties } = await api.fetchProperties(agencyId)
}
catch (error) {
  if (error instanceof ApiUnauthorizedError) {
    // Credentials are wrong — fail fast, no retry
    console.error('Check your provider ID and token.')
  }
  else if (error instanceof ApiRetryExhaustedError) {
    // Transient failure survived all retries
    console.error(`Failed after ${error.attempts} attempts.`, error.cause)
  }
  else if (error instanceof ApiResponseValidationError) {
    // The API changed its response shape
    console.error('Schema mismatch:', error.zodError.format())
  }
  else if (error instanceof ApimoError) {
    // Any other library error
    console.error(error.message)
  }
}
```

### Disabling retries

```typescript
const api = new Apimo(providerId, token, {
  retry: { attempts: 1 }, // 1 attempt = no retries
})
```

## Rate Limiting

The library uses [Bottleneck](https://github.com/SGrondin/bottleneck) internally to throttle requests to **10 per second** — well within Apimo's documented daily limits. No extra configuration is required.

## TypeScript

All public methods and types are fully typed. Import what you need:

```typescript
import type {
  AdditionalConfig,
  ApimoAgency,
  ApimoProperty,
  CatalogEntry,
} from 'apimo.js'
```

## Development

```bash
# Install dependencies
yarn install

# Run tests
yarn test

# Run tests with coverage
yarn test-coverage

# Lint, and fix what can be fixed
yarn lint
yarn lint:fix

# Build, then check that the package loads in plain Node
yarn build
yarn test-package
```

## Getting API Credentials

You need two things to use this library:

1. **Provider ID** — a numeric string identifying your site
2. **API Token** — your secret authentication token

Request both by contacting [Apimo customer service](https://apimo.net/en/contact/).

## Roadmap

- [ ] Minified production build
- [ ] Complete JSDoc coverage for all public methods

## Support

- 📖 [Apimo API Documentation](https://apimo.net/en/api/webservice/)
- 🐛 [Issue Tracker](https://github.com/Neikow/apimo.js/issues)
- 💬 [Discussions](https://github.com/Neikow/apimo.js/discussions)

## License

MIT — see [LICENSE](LICENSE) for details.

---

Made with ❤️ by [Vitaly Lysen](https://lysen.dev)

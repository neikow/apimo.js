# Apimo.js

[![npm version](https://badge.fury.io/js/apimo.js.svg)](https://badge.fury.io/js/apimo.js)
[![CI](https://github.com/Neikow/apimo.js/actions/workflows/ci.yml/badge.svg)](https://github.com/Neikow/apimo.js/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Neikow/apimo.js/branch/main/graph/badge.svg)](https://codecov.io/gh/Neikow/apimo.js)

A TypeScript-first wrapper for the [Apimo API](https://apimo.net/en/api/webservice/) with intelligent caching, automatic retries, and rate limiting for building custom real estate websites.

> **Note:** This library is in active development. No breaking changes are planned, but please pin your version in production.

## Features

- 🔷 **TypeScript-first** — Full type safety with runtime Zod response validation (warn-and-return by default; see `validateResponse`)
- 📦 **Smart caching** — Memory, Filesystem, and Dummy cache adapters with automatic TTL invalidation
- 🔁 **Automatic retries** — Configurable retry strategy (exponential / linear / fixed back-off) for transient failures
- 🚦 **Rate limiting** — Built-in Bottleneck throttle to stay within Apimo's API limits
- 🌍 **Multi-language** — First-class `culture` support for all endpoints and catalog lookups
- 🏗️ **Full coverage** — Properties, agencies, users, and catalog endpoints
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
      cache: { active: true, adapter: new MemoryCache() },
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
  baseUrl: 'https://api.apimo.pro',

  // Default language for all requests. Default: 'en'
  culture: 'en',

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
    // Back-off strategy: 'exponential' | 'linear' | 'fixed'. Default: 'exponential'
    backoff: 'exponential',
  },

  // How to handle a response that fails Zod validation: 'error' throws, 'warn' logs and returns the raw payload (default), 'off' skips validation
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
  culture: 'fr',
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

#### `fetchUsers(agencyId)`

```typescript
const result = await api.fetchUsers(agencyId)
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

Resolves a single catalog entry ID to its localized name using the cache. Returns `{ name, namePlural }`, or `null` when the ID is unknown.

```typescript
const type = await api.getCatalogEntry('property_type', property.type, { culture: 'en' })
console.log(type?.name)
```

## Error Handling

All errors thrown by the library extend `ApimoError`, so you can catch them selectively.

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
| `ApiResponseValidationError` | Response body doesn't match expected schema (thrown when `validateResponse` is `'error'`) — has `.url`, `.zodError` |
| `ApiConfigurationError` | Invalid constructor arguments (empty credentials, bad `baseUrl`) |
| `ApiRetryExhaustedError` | All retry attempts failed — has `.attempts`, `.cause` |

### Retry behaviour

Retries are applied automatically to **transient** errors (429, 5xx, network failures). **Non-transient** errors (4xx except 429, schema validation failures) are thrown immediately without retrying.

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

## Resolving catalog IDs

Responses return raw numeric catalog IDs (for example, `{ type: 1, category: 6 }`). Use `getCatalogEntry` to resolve an ID to its localized name via the cache:

```typescript
const type = await api.getCatalogEntry('property_type', property.type, { culture: 'en' })
console.log(type?.name)
```

Unknown IDs return `null`.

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

# Lint
yarn lint

# Build
yarn build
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

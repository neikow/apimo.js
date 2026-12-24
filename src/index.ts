// Retry / request types
export type { ApimoRequestContext, BackoffStrategy, RetryConfig } from './api/mutator.js'

// Constants
export type { CatalogName } from './consts/catalogs.js'

export type { ApiCulture } from './consts/languages.js'

// Main client
export { type AdditionalConfig, Apimo, DEFAULT_ADDITIONAL_CONFIG, DEFAULT_BASE_URL, type RequestOptions } from './core/api.js'
// Backward compatibility - keep Api as alias
export { Apimo as Api } from './core/api.js'

// Errors
export {
  ApiBadRequestError,
  ApiConfigurationError,
  ApiForbiddenError,
  ApiHttpError,
  ApimoError,
  ApiNotFoundError,
  ApiRateLimitError,
  ApiResponseParseError,
  ApiResponseValidationError,
  ApiRetryExhaustedError,
  ApiServerError,
  ApiTimeoutError,
  ApiUnauthorizedError,
} from './errors/index.js'

// Domain types — generated from the vendored OpenAPI spec (src/generated).
// The `Apimo*` aliases preserve the names exported by previous versions.
export type {
  Agency as ApimoAgency,
  PropertyAgreement as ApimoAgreement,
  PropertyArea as ApimoArea,
  PropertyCommentsItem as ApimoComment,
  PropertyConstruction as ApimoConstruction,
  Contact as ApimoContact,
  PropertyFloor as ApimoFloor,
  PropertyHeating as ApimoHeating,
  Lead as ApimoLead,
  PropertyPicturesItem as ApimoPicture,
  PropertyPrice as ApimoPrice,
  Property as ApimoProperty,
  PropertyRegulationsItem as ApimoRegulation,
  Request as ApimoRequest,
  PropertyResidence as ApimoResidence,
  User as ApimoUser,
  PropertyView as ApimoView,
  PropertyWater as ApimoWater,
} from './generated/client/model/index.js'

// Catalog entry shape (cache layer)
export type { CatalogEntry } from './schemas/common.js'

// Cache adapters
export { DummyCache } from './services/storage/dummy.cache.js'
export { FilesystemCache } from './services/storage/filesystem.cache.js'
export { MemoryCache } from './services/storage/memory.cache.js'
export { RedisCache, type RedisCacheClient, type RedisCacheSettings } from './services/storage/redis.cache.js'

// Cache types and errors
export { type ApiCacheAdapter, CacheExpiredError, type CatalogEntryName } from './services/storage/types.js'

// Utility types
export type { DeepPartial } from './types/index.js'
export type { ApiSearchParams } from './utils/url.js'

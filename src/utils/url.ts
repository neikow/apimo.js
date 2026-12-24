import type { ApiCulture } from '../consts/languages.js'
import type { LACK_OF_DOCUMENTATION } from '../types/index.js'

export interface ApiSearchParams {
  culture?: ApiCulture
  limit?: number
  offset?: number
  timestamp?: number
  step?: LACK_OF_DOCUMENTATION
  status?: LACK_OF_DOCUMENTATION
  group?: LACK_OF_DOCUMENTATION

  [key: string]: string | number | undefined
}

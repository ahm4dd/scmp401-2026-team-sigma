import { SetMetadata } from '@nestjs/common'

export const IDEMPOTENT_KEY = 'idempotent'

/**
 * Marks a financial mutation route as requiring X-Idempotency-Key enforcement (ADR 0004).
 * Full interceptor enforcement is implemented in S3-21 (#37).
 */
export const Idempotent = () => SetMetadata(IDEMPOTENT_KEY, true)

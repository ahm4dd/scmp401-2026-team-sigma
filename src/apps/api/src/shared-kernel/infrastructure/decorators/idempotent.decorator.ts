import { SetMetadata } from '@nestjs/common'

export const IDEMPOTENT_KEY = 'idempotent'

/**
 * Marks a financial mutation route as requiring X-Idempotency-Key enforcement (ADR 0004, S3-21).
 * Enforced globally by IdempotencyInterceptor alongside transactional persistence in UnitOfWork.
 */
export const Idempotent = () => SetMetadata(IDEMPOTENT_KEY, true)

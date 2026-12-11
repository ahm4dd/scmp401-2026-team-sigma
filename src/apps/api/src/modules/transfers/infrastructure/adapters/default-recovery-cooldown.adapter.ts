import { Injectable } from '@nestjs/common'

import type { RecoveryCooldownPort } from '@/modules/transfers/application/ports/recovery-cooldown.port.js'

/**
 * Default recovery-cooldown adapter used before S3-14 (`AuthModule`) lands.
 * S3-14 replaces this with the `auth_schema.users.recovery_cooldown_until` check.
 */
@Injectable()
export class DefaultRecoveryCooldownAdapter implements RecoveryCooldownPort {
  isInRecoveryCooldown(_userId: string, _now: Date): Promise<boolean> {
    return Promise.resolve(false)
  }
}

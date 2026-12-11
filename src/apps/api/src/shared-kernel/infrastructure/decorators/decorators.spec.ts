import 'reflect-metadata'
import { describe, expect, it } from 'vitest'

import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import {
  IDEMPOTENT_KEY,
  Idempotent,
} from '@/shared-kernel/infrastructure/decorators/idempotent.decorator.js'
import {
  IS_PUBLIC_KEY,
  Public,
} from '@/shared-kernel/infrastructure/decorators/public.decorator.js'
import { ROLES_KEY, Roles } from '@/shared-kernel/infrastructure/decorators/roles.decorator.js'

class DummyController {
  @Idempotent()
  @Public()
  @Roles(Role.CUSTOMER, Role.BANK_STAFF)
  handle(): void {
    // decorator metadata test target
  }
}

describe('shared-kernel infrastructure decorators', () => {
  it('attaches @Idempotent, @Public, and @Roles metadata', () => {
    const handler = DummyController.prototype.handle
    expect(Reflect.getMetadata(IDEMPOTENT_KEY, handler)).toBe(true)
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true)
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([Role.CUSTOMER, Role.BANK_STAFF])
  })
})

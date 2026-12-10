import { SetMetadata } from '@nestjs/common'

import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const ROLES_KEY = 'roles'

export const Roles = (...roles: RoleValue[]) => SetMetadata(ROLES_KEY, roles)

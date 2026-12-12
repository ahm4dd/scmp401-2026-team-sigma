import { useCurrentUser } from '@/hooks/use-auth-session.js'
import { hasAllowedRole } from '@/lib/rbac.js'

import type { Role } from '@/lib/rbac.js'
import type { ReactNode } from 'react'

export interface RoleGateProps {
  readonly allowed: readonly Role[]
  readonly role?: Role
  readonly fallback?: ReactNode
  readonly children: ReactNode
}

export function RoleGate({ allowed, role, fallback = null, children }: RoleGateProps) {
  const { data } = useCurrentUser({ enabled: role === undefined })
  const activeRole = role ?? data?.user.role

  if (!hasAllowedRole(activeRole, allowed)) {
    return fallback
  }

  return children
}

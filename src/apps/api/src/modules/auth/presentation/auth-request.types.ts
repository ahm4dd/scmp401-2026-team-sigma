import type { AuthenticatedPrincipalContext } from '@/modules/auth/application/services/auth.service.js'
import type { Request } from 'express'

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedPrincipalContext
  user?: AuthenticatedPrincipalContext
}

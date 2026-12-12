import { SetMetadata } from '@nestjs/common'

export const THROTTLE_PROFILE_KEY = 'throttle_profile'

export type ThrottleProfileKind = 'auth'

/**
 * Selects a rate-limit profile on a controller or route handler (SAS §4.3, Rule 02).
 */
export const ThrottleProfile = (profile: ThrottleProfileKind) =>
  SetMetadata(THROTTLE_PROFILE_KEY, profile)

import { trustProfiles } from '@workspace/database/risk'
import { eq } from 'drizzle-orm'

export const fixture = [trustProfiles, eq]

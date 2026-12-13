import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Risk schema namespace (ADR 0003).
 */
export const riskSchema = pgSchema('risk_schema')

export const riskTierEnum = riskSchema.enum('risk_tier_enum', ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])

import { pgSchema } from 'drizzle-orm/pg-core'

/**
 * Risk schema namespace (ADR 0003).
 * Tables and migrations are authored in S3-11 (#29); do not add business tables during scaffold.
 */
export const riskSchema = pgSchema('risk_schema')

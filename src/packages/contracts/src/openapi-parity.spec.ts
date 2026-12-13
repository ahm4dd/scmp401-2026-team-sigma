import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

import * as contracts from './index.js'

const OPENAPI_PATH = resolve(import.meta.dirname, '../../../../docs/ui-ux/openapi.yaml')

type JsonObject = Readonly<Record<string, unknown>>

interface NormalizedSchema {
  type?: string
  nullable?: boolean
  enum?: readonly unknown[]
  format?: string
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  default?: unknown
  additionalProperties?: boolean
  required?: readonly string[]
  properties?: Record<string, NormalizedSchema>
  items?: NormalizedSchema
  anyOf?: readonly NormalizedSchema[]
}

interface OpenApiParameter {
  readonly name: string
  readonly in: 'path' | 'query' | 'header' | 'cookie'
  readonly required?: boolean
  readonly schema?: JsonObject
}

interface OpenApiDocument {
  readonly paths: Record<string, JsonObject>
  readonly components: {
    readonly schemas: Record<string, JsonObject>
    readonly parameters: Record<string, JsonObject>
  }
}

/**
 * Zod v4 emits built-in format regexes alongside `format` for `uuid`, `date-time`, and
 * `email`. OpenAPI 3.0.3 expresses those constraints with `format` alone.
 */
const ZOD_BUILTIN_REGEX_FORMATS = new Set(['uuid', 'date-time', 'email'])

/**
 * OpenAPI `format: password` is a UI masking hint with no structural Zod equivalent.
 */
const OPENAPI_UI_ONLY_FORMATS = new Set(['password'])

/**
 * ADR 0009 explicitly keeps the frozen 41-code `ERR_*` catalog in `api` (ADR 0002) rather
 * than duplicating it in `@workspace/contracts`, so `ProblemDetails.errorCode` is `z.string()`
 * in Zod and `$ref: '#/components/schemas/ErrorCode'` in OpenAPI.
 */
const INTENTIONAL_ENUM_EXCEPTIONS = new Set(['ProblemDetails.properties.errorCode'])

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveRef(node: unknown, root: OpenApiDocument): JsonObject {
  if (!isRecord(node)) {
    throw new Error(`Expected OpenAPI schema object, received: ${String(node)}`)
  }
  const ref = node['$ref']
  if (typeof ref !== 'string') {
    return node
  }
  if (!ref.startsWith('#/')) {
    throw new Error(`Unsupported external OpenAPI $ref: ${ref}`)
  }
  const segments = ref.slice(2).split('/')
  let current: unknown = root
  for (const segment of segments) {
    if (!isRecord(current) || !(segment in current)) {
      throw new Error(`Unresolvable OpenAPI $ref: ${ref}`)
    }
    current = current[segment]
  }
  const resolved = resolveRef(current, root)
  const merged: Record<string, unknown> = { ...resolved }
  for (const [key, value] of Object.entries(node)) {
    if (key !== '$ref') {
      merged[key] = value
    }
  }
  return merged
}

function normalizeOpenApiSchema(
  raw: unknown,
  root: OpenApiDocument,
  options: { readonly includeDefault?: boolean } = {},
): NormalizedSchema {
  const schema = resolveRef(raw, root)
  const nullable = schema['nullable'] === true

  const unionBranches = schema['oneOf'] ?? schema['anyOf']
  if (Array.isArray(unionBranches)) {
    const normalized: NormalizedSchema = {
      anyOf: unionBranches.map((branch) => normalizeOpenApiSchema(branch, root, options)),
    }
    if (nullable) {
      normalized.nullable = true
    }
    return normalized
  }

  if (Array.isArray(schema['allOf'])) {
    const merged: NormalizedSchema = {}
    for (const part of schema['allOf']) {
      const normalizedPart = normalizeOpenApiSchema(part, root, options)
      if (normalizedPart.properties) {
        merged.properties = { ...merged.properties, ...normalizedPart.properties }
      }
      if (normalizedPart.required) {
        merged.required = [
          ...new Set([...(merged.required ?? []), ...normalizedPart.required]),
        ].toSorted()
      }
      if (normalizedPart.type !== undefined) merged.type = normalizedPart.type
      if (normalizedPart.enum !== undefined) merged.enum = normalizedPart.enum
      if (normalizedPart.format !== undefined) merged.format = normalizedPart.format
      if (normalizedPart.pattern !== undefined) merged.pattern = normalizedPart.pattern
      if (normalizedPart.minLength !== undefined) merged.minLength = normalizedPart.minLength
      if (normalizedPart.maxLength !== undefined) merged.maxLength = normalizedPart.maxLength
      if (normalizedPart.minimum !== undefined) merged.minimum = normalizedPart.minimum
      if (normalizedPart.maximum !== undefined) merged.maximum = normalizedPart.maximum
      if (normalizedPart.additionalProperties !== undefined) {
        merged.additionalProperties = normalizedPart.additionalProperties
      }
    }
    if (nullable) {
      merged.nullable = true
    }
    return merged
  }

  const out: NormalizedSchema = {}
  if (typeof schema['type'] === 'string') out.type = schema['type']
  if (nullable) out.nullable = true
  if (Array.isArray(schema['enum'])) out.enum = schema['enum']
  if (typeof schema['format'] === 'string' && !OPENAPI_UI_ONLY_FORMATS.has(schema['format'])) {
    out.format = schema['format']
  }
  if (
    typeof schema['pattern'] === 'string' &&
    !(out.format !== undefined && ZOD_BUILTIN_REGEX_FORMATS.has(out.format))
  ) {
    out.pattern = schema['pattern']
  }
  if (typeof schema['minLength'] === 'number') out.minLength = schema['minLength']
  if (typeof schema['maxLength'] === 'number') out.maxLength = schema['maxLength']
  if (typeof schema['minimum'] === 'number' && schema['minimum'] !== Number.MIN_SAFE_INTEGER) {
    out.minimum = schema['minimum']
  }
  if (typeof schema['maximum'] === 'number' && schema['maximum'] !== Number.MAX_SAFE_INTEGER) {
    out.maximum = schema['maximum']
  }
  if (options.includeDefault && 'default' in schema) out.default = schema['default']
  if (typeof schema['additionalProperties'] === 'boolean') {
    out.additionalProperties = schema['additionalProperties']
  }
  if (Array.isArray(schema['required'])) {
    out.required = schema['required'].filter((v): v is string => typeof v === 'string').toSorted()
  }
  if (isRecord(schema['properties'])) {
    const props: Record<string, NormalizedSchema> = {}
    for (const [propName, propSchema] of Object.entries(schema['properties'])) {
      props[propName] = normalizeOpenApiSchema(propSchema, root, options)
    }
    out.properties = props
  }
  if (schema['items'] !== undefined) {
    out.items = normalizeOpenApiSchema(schema['items'], root, options)
  }
  return out
}

function normalizeZodJsonSchema(
  raw: unknown,
  options: { readonly includeDefault?: boolean } = {},
): NormalizedSchema {
  if (!isRecord(raw)) {
    throw new Error(`Expected Zod JSON Schema object, received: ${String(raw)}`)
  }

  const unionBranches = raw['anyOf'] ?? raw['oneOf']
  if (Array.isArray(unionBranches)) {
    const nullIndex = unionBranches.findIndex((b) => isRecord(b) && b['type'] === 'null')
    if (unionBranches.length === 2 && nullIndex !== -1) {
      const inner = normalizeZodJsonSchema(unionBranches[1 - nullIndex], options)
      return { ...inner, nullable: true }
    }
    return {
      anyOf: unionBranches.map((branch) => normalizeZodJsonSchema(branch, options)),
    }
  }

  const out: NormalizedSchema = {}
  const rawType = raw['type']
  if (Array.isArray(rawType)) {
    const nonNull = rawType.filter((t): t is string => typeof t === 'string' && t !== 'null')
    if (nonNull.length === 1) {
      out.type = nonNull[0]
    }
    if (rawType.includes('null')) {
      out.nullable = true
    }
  } else if (typeof rawType === 'string') {
    out.type = rawType
  }

  if ('const' in raw) {
    out.enum = [raw['const']]
  } else if (Array.isArray(raw['enum'])) {
    out.enum = raw['enum']
  }

  const format = typeof raw['format'] === 'string' ? raw['format'] : undefined
  if (format !== undefined) {
    out.format = format
  }
  if (
    typeof raw['pattern'] === 'string' &&
    !(format !== undefined && ZOD_BUILTIN_REGEX_FORMATS.has(format))
  ) {
    out.pattern = raw['pattern']
  }

  if (typeof raw['minLength'] === 'number') out.minLength = raw['minLength']
  if (typeof raw['maxLength'] === 'number') out.maxLength = raw['maxLength']
  if (typeof raw['minimum'] === 'number' && raw['minimum'] !== Number.MIN_SAFE_INTEGER) {
    out.minimum = raw['minimum']
  }
  if (typeof raw['maximum'] === 'number' && raw['maximum'] !== Number.MAX_SAFE_INTEGER) {
    out.maximum = raw['maximum']
  }
  if (options.includeDefault && 'default' in raw) out.default = raw['default']
  if (raw['additionalProperties'] === false) {
    out.additionalProperties = false
  }
  if (Array.isArray(raw['required'])) {
    out.required = raw['required'].filter((v): v is string => typeof v === 'string').toSorted()
  }
  if (isRecord(raw['properties'])) {
    const props: Record<string, NormalizedSchema> = {}
    for (const [propName, propSchema] of Object.entries(raw['properties'])) {
      props[propName] = normalizeZodJsonSchema(propSchema, options)
    }
    out.properties = props
  }
  if (raw['items'] !== undefined) {
    out.items = normalizeZodJsonSchema(raw['items'], options)
  }

  return out
}

function diffSchemas(
  zodSchema: NormalizedSchema,
  openApiSchema: NormalizedSchema,
  path: string,
): string[] {
  const diffs: string[] = []

  const scalarKeys = [
    'type',
    'nullable',
    'format',
    'pattern',
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'default',
    'additionalProperties',
  ] as const

  for (const key of scalarKeys) {
    const zVal = zodSchema[key]
    const oVal = openApiSchema[key]
    if (zVal !== oVal) {
      diffs.push(`${path}.${key}: zod=${JSON.stringify(zVal)} vs openapi=${JSON.stringify(oVal)}`)
    }
  }

  if (
    !INTENTIONAL_ENUM_EXCEPTIONS.has(path) &&
    JSON.stringify(zodSchema.enum) !== JSON.stringify(openApiSchema.enum)
  ) {
    diffs.push(
      `${path}.enum: zod=${JSON.stringify(zodSchema.enum)} vs openapi=${JSON.stringify(openApiSchema.enum)}`,
    )
  }

  if (JSON.stringify(zodSchema.required) !== JSON.stringify(openApiSchema.required)) {
    diffs.push(
      `${path}.required: zod=${JSON.stringify(zodSchema.required)} vs openapi=${JSON.stringify(openApiSchema.required)}`,
    )
  }

  if (zodSchema.properties !== undefined || openApiSchema.properties !== undefined) {
    const zProps = zodSchema.properties ?? {}
    const oProps = openApiSchema.properties ?? {}
    const propNames = [...new Set([...Object.keys(zProps), ...Object.keys(oProps)])].toSorted()
    for (const propName of propNames) {
      const zProp = zProps[propName]
      const oProp = oProps[propName]
      const propPath = `${path}.properties.${propName}`
      if (zProp === undefined) {
        diffs.push(`${propPath}: present in openapi.yaml but missing in Zod schema`)
      } else if (oProp === undefined) {
        diffs.push(`${propPath}: present in Zod schema but missing in openapi.yaml`)
      } else {
        diffs.push(...diffSchemas(zProp, oProp, propPath))
      }
    }
  }

  if (zodSchema.items !== undefined || openApiSchema.items !== undefined) {
    if (zodSchema.items === undefined) {
      diffs.push(`${path}.items: present in openapi.yaml but missing in Zod schema`)
    } else if (openApiSchema.items === undefined) {
      diffs.push(`${path}.items: present in Zod schema but missing in openapi.yaml`)
    } else {
      diffs.push(...diffSchemas(zodSchema.items, openApiSchema.items, `${path}.items`))
    }
  }

  if (zodSchema.anyOf !== undefined || openApiSchema.anyOf !== undefined) {
    const zBranches = zodSchema.anyOf ?? []
    const oBranches = openApiSchema.anyOf ?? []
    if (zBranches.length === oBranches.length) {
      for (const [index, zBranch] of zBranches.entries()) {
        const oBranch = oBranches[index]
        if (oBranch !== undefined) {
          diffs.push(...diffSchemas(zBranch, oBranch, `${path}.anyOf[${index}]`))
        }
      }
    } else {
      diffs.push(`${path}.anyOf.length: zod=${zBranches.length} vs openapi=${oBranches.length}`)
    }
  }

  return diffs
}

function toJsonSchema(schema: z.ZodType): JsonObject {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonObject
}

/**
 * Direct mapping from exported Zod schemas to `components.schemas.<Name>` in openapi.yaml.
 * Every exported Zod request/response/common schema must be registered here or in one of
 * the explicit parameter/inline/non-HTTP registries below.
 */
const COMPONENT_SCHEMA_MAPPINGS: Readonly<Record<string, string>> = {
  // Common primitives & responses
  uuidV4Schema: 'UuidV4',
  accountNumberSchema: 'AccountNumber',
  currencySchema: 'Currency',
  moneyAmountInputSchema: 'MoneyAmountInput',
  depositAmountInputSchema: 'MoneyAmountInput',
  transactionAmountInputSchema: 'MoneyAmountInput',
  moneyAmountOutputSchema: 'MoneyAmountOutput',
  rateDecimalOutputSchema: 'RateDecimalOutput',
  sha256HexSchema: 'Sha256Hex',
  roleSchema: 'Role',
  userAuthStatusSchema: 'UserAuthStatus',
  accountTypeSchema: 'AccountType',
  accountStatusSchema: 'AccountStatus',
  riskTierSchema: 'RiskTier',
  transactionTypeSchema: 'TransactionType',
  transactionStatusSchema: 'TransactionStatus',
  auditOutcomeSchema: 'AuditOutcome',
  reportFormatSchema: 'ReportFormat',
  validationIssueSchema: 'ValidationIssue',
  problemDetailsSchema: 'ProblemDetails',
  dependencyHealthStatusSchema: 'DependencyHealthStatus',
  healthResponseSchema: 'HealthResponse',
  readinessIndicatorSchema: 'ReadinessIndicator',
  readinessResponseSchema: 'ReadinessResponse',

  // Auth
  authUserProfileSchema: 'AuthUserProfile',
  loginRequestSchema: 'LoginRequest',
  loginChallengeResponseSchema: 'LoginChallengeResponse',
  authSessionResponseSchema: 'AuthSessionResponse',
  loginResponseSchema: 'LoginResponse',
  verifyMfaRequestSchema: 'VerifyMfaRequest',
  transferStepUpMfaRequestSchema: 'TransferStepUpMfaRequest',
  accountFreezeStepUpMfaRequestSchema: 'AccountFreezeStepUpMfaRequest',
  accountUnlockStepUpMfaRequestSchema: 'AccountUnlockStepUpMfaRequest',
  mfaRecoveryReferenceStepUpMfaRequestSchema: 'MfaRecoveryReferenceStepUpMfaRequest',
  stepUpMfaRequestSchema: 'StepUpMfaRequest',
  stepUpMfaResponseSchema: 'StepUpMfaResponse',
  currentUserResponseSchema: 'CurrentUserResponse',
  passwordRecoveryRequestSchema: 'PasswordRecoveryRequest',
  passwordRecoveryRequestedResponseSchema: 'PasswordRecoveryRequestedResponse',
  passwordRecoveryConfirmRequestSchema: 'PasswordRecoveryConfirmRequest',
  passwordRecoveryConfirmResponseSchema: 'PasswordRecoveryConfirmResponse',
  mfaRecoveryRequestSchema: 'MfaRecoveryRequest',
  mfaRecoveryResponseSchema: 'MfaRecoveryResponse',
  unlockAccountRequestSchema: 'UnlockAccountRequest',
  unlockAccountResponseSchema: 'UnlockAccountResponse',
  staffKycReferenceRequestSchema: 'StaffKycReferenceRequest',
  staffKycReferenceResponseSchema: 'StaffKycReferenceResponse',

  // Accounts
  createAccountRequestSchema: 'CreateAccountRequest',
  accountResponseSchema: 'AccountResponse',
  accountListResponseSchema: 'AccountListResponse',
  transactionHistoryItemSchema: 'TransactionHistoryItem',
  transactionHistoryResponseSchema: 'TransactionHistoryResponse',
  createDepositRequestSchema: 'CreateDepositRequest',
  depositResponseSchema: 'DepositResponse',
  createWithdrawalRequestSchema: 'CreateWithdrawalRequest',
  withdrawalResponseSchema: 'WithdrawalResponse',

  // Transfers
  createTransferRequestSchema: 'CreateTransferRequest',
  transferResponseSchema: 'TransferResponse',

  // Payments
  merchantSummarySchema: 'MerchantSummary',
  merchantListResponseSchema: 'MerchantListResponse',
  createPaymentRequestSchema: 'CreatePaymentRequest',
  paymentResponseSchema: 'PaymentResponse',

  // Admin
  freezeAccountRequestSchema: 'FreezeAccountRequest',
  unfreezeAccountRequestSchema: 'UnfreezeAccountRequest',
  accountStateTransitionResponseSchema: 'AccountStateTransitionResponse',
  activityMetricSchema: 'ActivityMetric',
  paymentActivityMetricSchema: 'PaymentActivityMetric',
  financialSummaryReportResponseSchema: 'FinancialSummaryReportResponse',
  auditLogEntrySchema: 'AuditLogEntry',
  securityAuditReportResponseSchema: 'SecurityAuditReportResponse',
  riskTierCohortSchema: 'RiskTierCohort',
  riskProfileExposureSchema: 'RiskProfileExposure',
  riskExposureReportResponseSchema: 'RiskExposureReportResponse',
  adminAccountLookupResponseSchema: 'AdminAccountLookupResponse',
}

/**
 * OpenAPI 3.0.3 nullable wrapper component schemas derived from base Zod schemas.
 */
const NULLABLE_COMPONENT_MAPPINGS: Readonly<Record<string, z.ZodType>> = {
  NullableUuidV4: contracts.uuidV4Schema.nullable(),
  NullableMoneyAmountOutput: contracts.moneyAmountOutputSchema.nullable(),
  NullableRole: contracts.roleSchema.nullable(),
}

/**
 * Reusable query pagination Zod schemas mapped to `components.parameters`.
 */
const SHARED_PARAMETER_MAPPINGS: Readonly<Record<string, readonly string[]>> = {
  offsetPaginationQuerySchema: ['PageQuery', 'PageSizeQuery'],
  cursorPaginationQuerySchema: ['CursorQuery', 'PageSizeQuery'],
}

/**
 * Route-level path & query Zod schemas mapped to OpenAPI operation parameters.
 */
const OPERATION_PARAMETER_MAPPINGS: Readonly<
  Record<
    string,
    {
      readonly path: string
      readonly method: 'get' | 'post' | 'put' | 'patch' | 'delete'
      readonly location: 'path' | 'query'
    }
  >
> = {
  accountIdParamSchema: {
    path: '/api/v1/accounts/{accountId}',
    method: 'get',
    location: 'path',
  },
  transferIdParamSchema: {
    path: '/api/v1/transfers/{transferId}',
    method: 'get',
    location: 'path',
  },
  paymentIdParamSchema: {
    path: '/api/v1/payments/{paymentId}',
    method: 'get',
    location: 'path',
  },
  listMyAccountsQuerySchema: {
    path: '/api/v1/accounts/me',
    method: 'get',
    location: 'query',
  },
  transactionHistoryQuerySchema: {
    path: '/api/v1/transactions/history',
    method: 'get',
    location: 'query',
  },
  listMerchantsQuerySchema: {
    path: '/api/v1/merchants',
    method: 'get',
    location: 'query',
  },
  financialSummaryReportQuerySchema: {
    path: '/api/v1/admin/reports/financial-summary',
    method: 'get',
    location: 'query',
  },
  securityAuditReportQuerySchema: {
    path: '/api/v1/admin/reports/security-audit',
    method: 'get',
    location: 'query',
  },
  riskExposureReportQuerySchema: {
    path: '/api/v1/admin/reports/risk-exposure',
    method: 'get',
    location: 'query',
  },
  adminAccountLookupQuerySchema: {
    path: '/api/v1/admin/accounts',
    method: 'get',
    location: 'query',
  },
}

/**
 * Reusable field-level Zod primitives inlined inside OpenAPI component schemas.
 */
const INLINE_FIELD_MAPPINGS: Readonly<
  Record<string, readonly { readonly component: string; readonly property: string }[]>
> = {
  totpCodeSchema: [
    { component: 'LoginRequest', property: 'totpCode' },
    { component: 'VerifyMfaRequest', property: 'totpCode' },
    { component: 'TransferStepUpMfaRequest', property: 'totpCode' },
    { component: 'AccountFreezeStepUpMfaRequest', property: 'totpCode' },
    { component: 'AccountUnlockStepUpMfaRequest', property: 'totpCode' },
    { component: 'PasswordRecoveryConfirmRequest', property: 'totpCode' },
  ],
  backupCodeSchema: [
    { component: 'PasswordRecoveryConfirmRequest', property: 'backupCode' },
    { component: 'MfaRecoveryRequest', property: 'backupCode' },
  ],
  stepUpActionSchema: [{ component: 'StepUpMfaResponse', property: 'action' }],
  mfaRecoveryMethodSchema: [{ component: 'MfaRecoveryRequest', property: 'recoveryMethod' }],
}

/**
 * Domain-internal contract enums not yet exposed on any HTTP endpoint in openapi.yaml.
 */
const NON_HTTP_ZOD_SCHEMAS = new Set(['journalEntrySideSchema', 'outboxStatusSchema'])

/**
 * OpenAPI-only component schemas owned outside `@workspace/contracts` (ADR 0009).
 */
const OPENAPI_ONLY_COMPONENTS = new Set(['ErrorCode'])

function collectExportedZodSchemas(): Readonly<Record<string, z.ZodType>> {
  const result: Record<string, z.ZodType> = {}
  for (const [name, value] of Object.entries(contracts)) {
    if (value instanceof z.ZodType) {
      result[name] = value
    }
  }
  return result
}

describe('OpenAPI ↔ Zod contract schema parity (F15 / ADR 0009)', () => {
  const openApiDoc = parseYaml(readFileSync(OPENAPI_PATH, 'utf8')) as OpenApiDocument
  const exportedZodSchemas = collectExportedZodSchemas()

  describe('exhaustive bidirectional registry coverage', () => {
    it('maps every exported Zod schema from @workspace/contracts so new schemas cannot bypass parity', () => {
      const mappedNames = new Set([
        ...Object.keys(COMPONENT_SCHEMA_MAPPINGS),
        ...Object.keys(SHARED_PARAMETER_MAPPINGS),
        ...Object.keys(OPERATION_PARAMETER_MAPPINGS),
        ...Object.keys(INLINE_FIELD_MAPPINGS),
        ...NON_HTTP_ZOD_SCHEMAS,
      ])

      const unmappedZodExports = Object.keys(exportedZodSchemas)
        .filter((name) => !mappedNames.has(name))
        .toSorted()

      const staleRegistryEntries = [...mappedNames]
        .filter((name) => !(name in exportedZodSchemas))
        .toSorted()

      expect(unmappedZodExports).toEqual([])
      expect(staleRegistryEntries).toEqual([])
    })

    it('maps every components.schemas entry in docs/ui-ux/openapi.yaml back to @workspace/contracts', () => {
      const coveredOpenApiSchemas = new Set([
        ...Object.values(COMPONENT_SCHEMA_MAPPINGS),
        ...Object.keys(NULLABLE_COMPONENT_MAPPINGS),
        ...OPENAPI_ONLY_COMPONENTS,
      ])

      const openApiSchemaNames = Object.keys(openApiDoc.components.schemas)
      const unmappedOpenApiSchemas = openApiSchemaNames
        .filter((name) => !coveredOpenApiSchemas.has(name))
        .toSorted()

      const missingOpenApiSchemas = [...coveredOpenApiSchemas]
        .filter((name) => !(name in openApiDoc.components.schemas))
        .toSorted()

      expect(unmappedOpenApiSchemas).toEqual([])
      expect(missingOpenApiSchemas).toEqual([])
    })
  })

  describe('components.schemas structural parity', () => {
    it.each(Object.entries(COMPONENT_SCHEMA_MAPPINGS))(
      '%s matches components.schemas.%s',
      (zodExportName, openApiName) => {
        const zodSchema = exportedZodSchemas[zodExportName]
        expect(zodSchema).toBeDefined()

        const openApiRaw = openApiDoc.components.schemas[openApiName]
        expect(openApiRaw).toBeDefined()

        const normalizedZod = normalizeZodJsonSchema(toJsonSchema(zodSchema as z.ZodType))
        const normalizedOpenApi = normalizeOpenApiSchema(openApiRaw, openApiDoc)

        expect(diffSchemas(normalizedZod, normalizedOpenApi, openApiName)).toEqual([])
      },
    )

    it.each(Object.entries(NULLABLE_COMPONENT_MAPPINGS))(
      'components.schemas.%s matches nullable Zod primitive',
      (openApiName, zodSchema) => {
        const openApiRaw = openApiDoc.components.schemas[openApiName]
        expect(openApiRaw).toBeDefined()

        const normalizedZod = normalizeZodJsonSchema(toJsonSchema(zodSchema))
        const normalizedOpenApi = normalizeOpenApiSchema(openApiRaw, openApiDoc)

        expect(diffSchemas(normalizedZod, normalizedOpenApi, openApiName)).toEqual([])
      },
    )
  })

  describe('inline field primitive parity', () => {
    it.each(Object.entries(INLINE_FIELD_MAPPINGS))(
      '%s matches its inline OpenAPI field definitions',
      (zodExportName, targets) => {
        const zodSchema = exportedZodSchemas[zodExportName]
        expect(zodSchema).toBeDefined()
        const normalizedZod = normalizeZodJsonSchema(toJsonSchema(zodSchema as z.ZodType))

        for (const { component, property } of targets) {
          const componentSchema = openApiDoc.components.schemas[component]
          expect(componentSchema).toBeDefined()
          const properties = componentSchema?.['properties']
          expect(isRecord(properties)).toBe(true)
          const fieldRaw = isRecord(properties) ? properties[property] : undefined
          expect(fieldRaw).toBeDefined()

          const normalizedOpenApi = normalizeOpenApiSchema(fieldRaw, openApiDoc)
          expect(diffSchemas(normalizedZod, normalizedOpenApi, `${component}.${property}`)).toEqual(
            [],
          )
        }
      },
    )
  })

  describe('path and query parameter parity', () => {
    it.each(Object.entries(SHARED_PARAMETER_MAPPINGS))(
      '%s matches shared components.parameters (%j)',
      (zodExportName, parameterComponentNames) => {
        const zodSchema = exportedZodSchemas[zodExportName]
        expect(zodSchema).toBeDefined()

        const zodJson = toJsonSchema(zodSchema as z.ZodType)
        const zodProps = isRecord(zodJson['properties']) ? zodJson['properties'] : {}
        const zodRequired = new Set(
          Array.isArray(zodJson['required'])
            ? zodJson['required'].filter((v): v is string => typeof v === 'string')
            : [],
        )

        const openApiParams = parameterComponentNames.map((componentName) => {
          const resolved = resolveRef(openApiDoc.components.parameters[componentName], openApiDoc)
          return resolved as unknown as OpenApiParameter
        })

        expect(openApiParams.map((p) => p.name).toSorted()).toEqual(
          Object.keys(zodProps).toSorted(),
        )

        for (const param of openApiParams) {
          expect(Boolean(param.required)).toBe(zodRequired.has(param.name))
          const normalizedZod = normalizeZodJsonSchema(zodProps[param.name], {
            includeDefault: true,
          })
          const normalizedOpenApi = normalizeOpenApiSchema(param.schema, openApiDoc, {
            includeDefault: true,
          })
          expect(
            diffSchemas(normalizedZod, normalizedOpenApi, `${zodExportName}.${param.name}`),
          ).toEqual([])
        }
      },
    )

    it.each(Object.entries(OPERATION_PARAMETER_MAPPINGS))(
      '%s matches OpenAPI operation parameters',
      (zodExportName, target) => {
        const zodSchema = exportedZodSchemas[zodExportName]
        expect(zodSchema).toBeDefined()

        const zodJson = toJsonSchema(zodSchema as z.ZodType)
        const zodProps = isRecord(zodJson['properties']) ? zodJson['properties'] : {}
        const zodRequired = new Set(
          Array.isArray(zodJson['required'])
            ? zodJson['required'].filter((v): v is string => typeof v === 'string')
            : [],
        )

        const pathItem = openApiDoc.paths[target.path]
        expect(pathItem).toBeDefined()
        const operation = pathItem?.[target.method]
        expect(isRecord(operation)).toBe(true)

        const pathLevelParams = Array.isArray(pathItem?.['parameters'])
          ? pathItem['parameters']
          : []
        const operationLevelParams =
          isRecord(operation) && Array.isArray(operation['parameters'])
            ? operation['parameters']
            : []

        const resolvedParams = [...pathLevelParams, ...operationLevelParams]
          .map((p) => resolveRef(p, openApiDoc) as unknown as OpenApiParameter)
          .filter((p) => p.in === target.location)

        expect(resolvedParams.map((p) => p.name).toSorted()).toEqual(
          Object.keys(zodProps).toSorted(),
        )

        for (const param of resolvedParams) {
          expect(Boolean(param.required)).toBe(zodRequired.has(param.name))
          const normalizedZod = normalizeZodJsonSchema(zodProps[param.name], {
            includeDefault: true,
          })
          const normalizedOpenApi = normalizeOpenApiSchema(param.schema, openApiDoc, {
            includeDefault: true,
          })
          expect(
            diffSchemas(normalizedZod, normalizedOpenApi, `${zodExportName}.${param.name}`),
          ).toEqual([])
        }
      },
    )
  })

  describe('drift detector negative self-tests', () => {
    it('flags added or removed properties and requiredness changes', () => {
      const zodBase = z.strictObject({
        amount: z.string().regex(/^\d+$/u),
        note: z.string().max(50).optional(),
      })
      const zodMutated = z.strictObject({
        amount: z.string().regex(/^\d+$/u),
        note: z.string().max(50),
        extraField: z.boolean(),
      })

      const diffs = diffSchemas(
        normalizeZodJsonSchema(toJsonSchema(zodMutated)),
        normalizeZodJsonSchema(toJsonSchema(zodBase)),
        'TestRequest',
      )

      expect(diffs.some((d) => d.includes('TestRequest.required'))).toBe(true)
      expect(diffs.some((d) => d.includes('TestRequest.properties.extraField'))).toBe(true)
    })

    it('flags enum value, regex pattern, string length, numeric bound, nullable, and strictness drift', () => {
      const zodA = z.strictObject({
        status: z.enum(['ACTIVE', 'FROZEN']),
        code: z
          .string()
          .regex(/^\d{6}$/u)
          .min(6)
          .max(6),
        count: z.number().int().min(1).max(10),
        reason: z.string().nullable(),
      })
      const zodB = z.object({
        status: z.enum(['ACTIVE', 'FROZEN', 'CLOSED']),
        code: z
          .string()
          .regex(/^\d{8}$/u)
          .min(6)
          .max(8),
        count: z.number().int().min(0).max(10),
        reason: z.string(),
      })

      const diffs = diffSchemas(
        normalizeZodJsonSchema(toJsonSchema(zodA)),
        normalizeZodJsonSchema(toJsonSchema(zodB)),
        'DriftSample',
      )

      expect(diffs.some((d) => d.includes('DriftSample.additionalProperties'))).toBe(true)
      expect(diffs.some((d) => d.includes('DriftSample.properties.status.enum'))).toBe(true)
      expect(diffs.some((d) => d.includes('DriftSample.properties.code.pattern'))).toBe(true)
      expect(diffs.some((d) => d.includes('DriftSample.properties.code.maxLength'))).toBe(true)
      expect(diffs.some((d) => d.includes('DriftSample.properties.count.minimum'))).toBe(true)
      expect(diffs.some((d) => d.includes('DriftSample.properties.reason.nullable'))).toBe(true)
    })

    it('matches Zod v4 exported uuid patterns and int safe-integer bounds symmetrically', () => {
      const zodParam = z.strictObject({
        id: z.uuid({ version: 'v4' }),
        page: z.coerce.number().int().min(1).default(1),
      })
      const zodJson = toJsonSchema(zodParam)
      const props = zodJson['properties'] as Record<string, unknown>

      const openApiStub: OpenApiDocument = {
        paths: {},
        components: { schemas: {}, parameters: {} },
      }

      const idZod = normalizeZodJsonSchema(props['id'])
      const idOpenApi = normalizeOpenApiSchema(props['id'], openApiStub)
      expect(diffSchemas(idZod, idOpenApi, 'ExportedParam.id')).toEqual([])

      const pageZod = normalizeZodJsonSchema(props['page'], { includeDefault: true })
      const pageOpenApi = normalizeOpenApiSchema(props['page'], openApiStub, {
        includeDefault: true,
      })
      expect(diffSchemas(pageZod, pageOpenApi, 'ExportedParam.page')).toEqual([])
    })
  })
})

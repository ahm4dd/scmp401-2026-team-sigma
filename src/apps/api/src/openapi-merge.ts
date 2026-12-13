import type { OpenAPIObject } from '@nestjs/swagger'

type ComponentsObject = NonNullable<OpenAPIObject['components']>
type PathItemObject = OpenAPIObject['paths'][string]
type SecuritySchemeEntry = NonNullable<ComponentsObject['securitySchemes']>[string]
type TagObject = NonNullable<OpenAPIObject['tags']>[number]

export const BUSINESS_API_PREFIX = '/api/v1/'

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const

export interface MergeOpenApiOptions {
  /**
   * When set, only paths starting with this prefix (e.g. `'/api/v1/'`) are merged from
   * `generated` into `baseline`; other baseline paths (such as operational `/health`) remain
   * untouched. When omitted, every path in `generated.paths` is merged.
   */
  readonly pathPrefix?: string
}

export function hasBusinessRoutes(
  document: OpenAPIObject,
  prefix: string = BUSINESS_API_PREFIX,
): boolean {
  return Object.keys(document.paths ?? {}).some((path) => path.startsWith(prefix))
}

function mergeTags(
  baselineTags: readonly TagObject[] | undefined,
  generatedTags: readonly TagObject[] | undefined,
): TagObject[] | undefined {
  if (!baselineTags?.length && !generatedTags?.length) {
    return baselineTags ? [] : undefined
  }
  const merged = structuredClone([...(baselineTags ?? [])])
  const seen = new Set(merged.map((tag) => tag.name))
  for (const tag of generatedTags ?? []) {
    if (!seen.has(tag.name)) {
      merged.push(structuredClone(tag))
      seen.add(tag.name)
    }
  }
  return merged
}

function mergeRecordPreferBaseline<T>(
  baseline: Record<string, T> | undefined,
  generated: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (!baseline && !generated) {
    return undefined
  }
  const result: Record<string, T> = baseline ? structuredClone(baseline) : {}
  for (const [key, value] of Object.entries(generated ?? {})) {
    if (!(key in result)) {
      result[key] = structuredClone(value)
    }
  }
  return result
}

function mergeRecordPreferGenerated<T>(
  baseline: Record<string, T> | undefined,
  generated: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (!baseline && !generated) {
    return undefined
  }
  return {
    ...(baseline ? structuredClone(baseline) : {}),
    ...(generated ? structuredClone(generated) : {}),
  }
}

function securitySchemeFingerprint(scheme: SecuritySchemeEntry): string | undefined {
  if ('$ref' in scheme) {
    return undefined
  }
  if (scheme.type === 'apiKey' && scheme.in && scheme.name) {
    return `${scheme.type}:${scheme.in}:${scheme.name}`
  }
  return undefined
}

function mergeSecuritySchemes(
  baseline: Record<string, SecuritySchemeEntry> | undefined,
  generated: Record<string, SecuritySchemeEntry> | undefined,
): Record<string, SecuritySchemeEntry> | undefined {
  if (!baseline && !generated) {
    return undefined
  }
  const result: Record<string, SecuritySchemeEntry> = baseline ? structuredClone(baseline) : {}
  const existingFingerprints = new Set(
    Object.values(result)
      .map((scheme) => securitySchemeFingerprint(scheme))
      .filter((fp): fp is string => fp !== undefined),
  )

  for (const [key, scheme] of Object.entries(generated ?? {})) {
    if (key in result) {
      continue
    }
    const fingerprint = securitySchemeFingerprint(scheme)
    if (fingerprint !== undefined && existingFingerprints.has(fingerprint)) {
      continue
    }
    result[key] = structuredClone(scheme)
    if (fingerprint !== undefined) {
      existingFingerprints.add(fingerprint)
    }
  }
  return result
}

function mergeComponents(
  baseline: ComponentsObject | undefined,
  generated: ComponentsObject | undefined,
): ComponentsObject | undefined {
  if (!baseline && !generated) {
    return undefined
  }

  const merged: ComponentsObject = {}
  const securitySchemes = mergeSecuritySchemes(
    baseline?.securitySchemes,
    generated?.securitySchemes,
  )
  const headers = mergeRecordPreferBaseline(baseline?.headers, generated?.headers)
  const parameters = mergeRecordPreferBaseline(baseline?.parameters, generated?.parameters)
  const schemas = mergeRecordPreferGenerated(baseline?.schemas, generated?.schemas)
  const examples = mergeRecordPreferBaseline(baseline?.examples, generated?.examples)
  const requestBodies = mergeRecordPreferBaseline(baseline?.requestBodies, generated?.requestBodies)
  const responses = mergeRecordPreferBaseline(baseline?.responses, generated?.responses)
  const links = mergeRecordPreferBaseline(baseline?.links, generated?.links)
  const callbacks = mergeRecordPreferBaseline(baseline?.callbacks, generated?.callbacks)

  if (securitySchemes) merged.securitySchemes = securitySchemes
  if (headers) merged.headers = headers
  if (parameters) merged.parameters = parameters
  if (schemas) merged.schemas = schemas
  if (examples) merged.examples = examples
  if (requestBodies) merged.requestBodies = requestBodies
  if (responses) merged.responses = responses
  if (links) merged.links = links
  if (callbacks) merged.callbacks = callbacks

  return merged
}

function mergePathItem(
  baselineItem: PathItemObject,
  generatedItem: PathItemObject,
): PathItemObject {
  const merged = structuredClone(baselineItem)
  for (const method of HTTP_METHODS) {
    const operation = generatedItem[method]
    if (operation !== undefined) {
      merged[method] = structuredClone(operation)
    }
  }
  return merged
}

/**
 * Non-destructively merges NestJS-generated OpenAPI operations and schemas into the committed
 * baseline `docs/ui-ux/openapi.yaml` document (F15 / ADR 0009).
 *
 * Implemented path+method operations update their matching entries in `baseline`, while all
 * unimplemented baseline paths, sibling methods, path-level parameters, shared components,
 * securitySchemes, tags, responses, and top-level metadata are preserved intact.
 */
export function mergeOpenApiDocuments(
  baseline: OpenAPIObject,
  generated: OpenAPIObject,
  options: MergeOpenApiOptions = {},
): OpenAPIObject {
  const merged = structuredClone(baseline)
  const mergedPaths = { ...merged.paths }

  for (const [pathKey, generatedItem] of Object.entries(generated.paths ?? {})) {
    if (options.pathPrefix !== undefined && !pathKey.startsWith(options.pathPrefix)) {
      continue
    }
    const existingItem = mergedPaths[pathKey]
    mergedPaths[pathKey] = existingItem
      ? mergePathItem(existingItem, generatedItem)
      : structuredClone(generatedItem)
  }

  merged.paths = mergedPaths

  const mergedTags = mergeTags(baseline.tags, generated.tags)
  if (mergedTags !== undefined) {
    merged.tags = mergedTags
  }

  const mergedComponents = mergeComponents(baseline.components, generated.components)
  if (mergedComponents !== undefined) {
    merged.components = mergedComponents
  }

  if (!merged.servers?.length && generated.servers?.length) {
    merged.servers = structuredClone(generated.servers)
  }

  if (!merged.security?.length && generated.security?.length) {
    merged.security = structuredClone(generated.security)
  }

  return merged
}

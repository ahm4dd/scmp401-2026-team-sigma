import { describe, expect, it } from 'vitest'

import { hasBusinessRoutes, mergeOpenApiDocuments } from './openapi-merge.js'

import type { OpenAPIObject } from '@nestjs/swagger'

function createBaselineDocument(): OpenAPIObject {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Team SIGMA Secure Banking API',
      version: '1.0.0',
      description: 'Authoritative S3-13 baseline contract.',
    },
    servers: [{ url: 'https://api.bank.sigma.local', description: 'Production' }],
    security: [{ cookieAuth: [] }],
    tags: [
      { name: 'Operational', description: 'Health and docs endpoints.' },
      { name: 'Auth', description: 'Authentication endpoints.' },
      { name: 'Accounts', description: 'Account endpoints.' },
    ],
    paths: {
      '/health': {
        get: {
          tags: ['Operational'],
          summary: 'Baseline health endpoint',
          responses: {
            '200': { description: 'OK' },
            '429': { $ref: '#/components/responses/RateLimited' },
          },
        },
      },
      '/api/v1/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Baseline login operation',
          responses: {
            '200': { description: 'Logged in' },
          },
        },
      },
      '/api/v1/accounts/{accountId}': {
        parameters: [{ $ref: '#/components/parameters/AccountIdPath' }],
        get: {
          tags: ['Accounts'],
          summary: 'Baseline get account',
          responses: {
            '200': { description: 'Account found' },
          },
        },
        delete: {
          tags: ['Accounts'],
          summary: 'Baseline close account (unimplemented)',
          responses: {
            '204': { description: 'Closed' },
          },
        },
      },
      '/api/v1/transfers': {
        post: {
          tags: ['Transfers'],
          summary: 'Unimplemented transfer route',
          responses: {
            '201': { description: 'Created' },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'sigma_session',
          description: 'Baseline HttpOnly session cookie.',
        },
      },
      parameters: {
        AccountIdPath: {
          name: 'accountId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      },
      responses: {
        RateLimited: {
          description: 'Too Many Requests',
        },
      },
      schemas: {
        LoginRequest: {
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
          },
        },
        TransferResponse: {
          type: 'object',
          properties: {
            transferId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  }
}

describe('openapi-merge (F15 non-destructive export)', () => {
  describe('hasBusinessRoutes', () => {
    it('returns false when only operational routes exist', () => {
      const generated: OpenAPIObject = {
        openapi: '3.0.0',
        info: { title: 'Generated', version: '1.0.0' },
        paths: {
          '/health': {
            get: {
              summary: 'Generated health',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      }

      expect(hasBusinessRoutes(generated)).toBe(false)
    })

    it('returns true when at least one /api/v1/ route exists', () => {
      const generated: OpenAPIObject = {
        openapi: '3.0.0',
        info: { title: 'Generated', version: '1.0.0' },
        paths: {
          '/health': {
            get: {
              summary: 'Generated health',
              responses: { '200': { description: 'OK' } },
            },
          },
          '/api/v1/auth/login': {
            post: {
              summary: 'Implemented login',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      }

      expect(hasBusinessRoutes(generated)).toBe(true)
    })
  })

  describe('mergeOpenApiDocuments', () => {
    it('produces an unchanged document when zero /api/v1/ paths exist and pathPrefix is /api/v1/', () => {
      const baseline = createBaselineDocument()
      const generated: OpenAPIObject = {
        openapi: '3.0.0',
        info: { title: 'Bare NestJS', version: '1.0.0' },
        tags: [],
        servers: [],
        paths: {
          '/health': {
            get: {
              summary: 'Bare NestJS health without 429',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
        components: {
          securitySchemes: {
            cookie: {
              type: 'apiKey',
              in: 'cookie',
              name: 'sigma_session',
            },
          },
          schemas: {},
        },
      }

      const merged = mergeOpenApiDocuments(baseline, generated, { pathPrefix: '/api/v1/' })

      expect(merged).toEqual(baseline)
    })

    it('updates implemented path+method operations while preserving unimplemented paths, sibling methods, parameters, components, tags, and securitySchemes', () => {
      const baseline = createBaselineDocument()
      const generated: OpenAPIObject = {
        openapi: '3.0.0',
        info: { title: 'Generated', version: '1.0.0' },
        tags: [
          { name: 'Auth', description: 'Minimal generated tag' },
          { name: 'NewTag', description: 'Added by new controller.' },
        ],
        paths: {
          '/health': {
            get: {
              summary: 'Bare generated health',
              responses: { '200': { description: 'OK' } },
            },
          },
          '/api/v1/accounts/{accountId}': {
            get: {
              tags: ['Accounts'],
              summary: 'Implemented NestJS get account',
              operationId: 'AccountsController_getAccount',
              responses: {
                '200': { description: 'Live NestJS response' },
              },
            },
          },
          '/api/v1/accounts/new-route': {
            post: {
              tags: ['Accounts'],
              summary: 'Brand new implemented route',
              responses: {
                '201': { description: 'Created' },
              },
            },
          },
        },
        components: {
          securitySchemes: {
            // Same apiKey cookie:sigma_session under a different key -> must not duplicate cookieAuth
            cookie: {
              type: 'apiKey',
              in: 'cookie',
              name: 'sigma_session',
            },
            // Distinct scheme -> should be preserved alongside cookieAuth
            internalHeader: {
              type: 'apiKey',
              in: 'header',
              name: 'X-Internal-Key',
            },
          },
          schemas: {
            LoginRequest: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1 },
              },
            },
            NewGeneratedSchema: {
              type: 'object',
              properties: {
                id: { type: 'string' },
              },
            },
          },
          responses: {
            RateLimited: { description: 'Minimal generated 429' },
            NewResponse: { description: 'Added response component' },
          },
        },
      }

      const merged = mergeOpenApiDocuments(baseline, generated, { pathPrefix: '/api/v1/' })

      // Top-level baseline metadata preserved
      expect(merged.openapi).toBe('3.0.3')
      expect(merged.info.description).toBe('Authoritative S3-13 baseline contract.')
      expect(merged.servers).toEqual(baseline.servers)
      expect(merged.security).toEqual(baseline.security)

      // Operational route untouched when pathPrefix is '/api/v1/'
      expect(merged.paths['/health']?.get?.summary).toBe('Baseline health endpoint')

      // Implemented method replaced, sibling method & path-level parameters preserved
      expect(merged.paths['/api/v1/accounts/{accountId}']?.get?.summary).toBe(
        'Implemented NestJS get account',
      )
      expect(merged.paths['/api/v1/accounts/{accountId}']?.delete?.summary).toBe(
        'Baseline close account (unimplemented)',
      )
      expect(merged.paths['/api/v1/accounts/{accountId}']?.parameters).toEqual(
        baseline.paths['/api/v1/accounts/{accountId}']?.parameters,
      )

      // Unimplemented business paths preserved
      expect(merged.paths['/api/v1/auth/login']).toEqual(baseline.paths['/api/v1/auth/login'])
      expect(merged.paths['/api/v1/transfers']).toEqual(baseline.paths['/api/v1/transfers'])

      // Brand-new route added
      expect(merged.paths['/api/v1/accounts/new-route']?.post?.summary).toBe(
        'Brand new implemented route',
      )

      // Tags preserved with baseline descriptions + new tag appended
      expect(merged.tags).toEqual([
        { name: 'Operational', description: 'Health and docs endpoints.' },
        { name: 'Auth', description: 'Authentication endpoints.' },
        { name: 'Accounts', description: 'Account endpoints.' },
        { name: 'NewTag', description: 'Added by new controller.' },
      ])

      // Components: schemas merged (generated updates matching, baseline unimplemented survives)
      expect(merged.components?.schemas?.['LoginRequest']).toEqual(
        generated.components?.schemas?.['LoginRequest'],
      )
      expect(merged.components?.schemas?.['TransferResponse']).toEqual(
        baseline.components?.schemas?.['TransferResponse'],
      )
      expect(merged.components?.schemas?.['NewGeneratedSchema']).toEqual(
        generated.components?.schemas?.['NewGeneratedSchema'],
      )

      // Shared responses/parameters/securitySchemes preserved without duplicating cookieAuth
      expect(merged.components?.responses?.['RateLimited']).toEqual({
        description: 'Too Many Requests',
      })
      expect(merged.components?.responses?.['NewResponse']).toEqual({
        description: 'Added response component',
      })
      expect(merged.components?.parameters?.['AccountIdPath']).toEqual(
        baseline.components?.parameters?.['AccountIdPath'],
      )
      expect(merged.components?.securitySchemes).toBeDefined()
      expect(Object.keys(merged.components!.securitySchemes!)).toEqual([
        'cookieAuth',
        'internalHeader',
      ])
    })

    it('merges all paths including operational ones when pathPrefix is omitted', () => {
      const baseline = createBaselineDocument()
      const generated: OpenAPIObject = {
        openapi: '3.0.0',
        info: { title: 'Generated', version: '1.0.0' },
        paths: {
          '/health': {
            get: {
              summary: 'Updated operational health',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      }

      const merged = mergeOpenApiDocuments(baseline, generated)

      expect(merged.paths['/health']?.get?.summary).toBe('Updated operational health')
      expect(merged.paths['/api/v1/transfers']).toEqual(baseline.paths['/api/v1/transfers'])
    })

    it('does not mutate baseline or generated input objects', () => {
      const baseline = createBaselineDocument()
      const baselineSnapshot = structuredClone(baseline)
      const generated: OpenAPIObject = {
        openapi: '3.0.0',
        info: { title: 'Generated', version: '1.0.0' },
        paths: {
          '/api/v1/auth/login': {
            post: {
              summary: 'Updated login',
              responses: { '200': { description: 'OK' } },
            },
          },
        },
      }
      const generatedSnapshot = structuredClone(generated)

      const merged = mergeOpenApiDocuments(baseline, generated, { pathPrefix: '/api/v1/' })
      merged.paths['/api/v1/auth/login']!.post!.summary = 'Mutated after merge'

      expect(baseline).toEqual(baselineSnapshot)
      expect(generated).toEqual(generatedSnapshot)
    })
  })
})

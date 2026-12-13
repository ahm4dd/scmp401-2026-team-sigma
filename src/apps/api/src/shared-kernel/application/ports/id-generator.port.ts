import type { IdGenerator } from '@/shared-kernel/domain/id-generator.js'

export const ID_GENERATOR_PORT_TOKEN = Symbol('ID_GENERATOR_PORT_TOKEN')

export type IdGeneratorPort = IdGenerator

export const uuidIdGenerator: IdGeneratorPort = {
  nextId: () => globalThis.crypto.randomUUID(),
}

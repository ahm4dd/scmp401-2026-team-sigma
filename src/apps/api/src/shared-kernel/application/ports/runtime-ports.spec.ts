import { describe, expect, it } from 'vitest'

import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import {
  ID_GENERATOR_PORT_TOKEN,
  uuidIdGenerator,
} from '@/shared-kernel/application/ports/id-generator.port.js'

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

describe('shared-kernel runtime ports (clock & id generator, F21)', () => {
  it('exports dedicated DI symbol tokens and a systemClock returning current Date instances', () => {
    expect(typeof CLOCK_PORT_TOKEN).toBe('symbol')
    const now = systemClock.now()
    expect(now).toBeInstanceOf(Date)
    expect(Number.isNaN(now.getTime())).toBe(false)
  })

  it('exports dedicated DI symbol tokens and a uuidIdGenerator returning distinct UUID v4 values', () => {
    expect(typeof ID_GENERATOR_PORT_TOKEN).toBe('symbol')
    const first = uuidIdGenerator.nextId()
    const second = uuidIdGenerator.nextId()
    expect(first).toMatch(UUID_V4_PATTERN)
    expect(second).toMatch(UUID_V4_PATTERN)
    expect(first).not.toBe(second)
  })
})

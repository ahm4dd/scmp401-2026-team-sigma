import type { Clock } from '@/shared-kernel/domain/clock.js'

export const CLOCK_PORT_TOKEN = Symbol('CLOCK_PORT_TOKEN')

export type ClockPort = Clock

export const systemClock: ClockPort = {
  now: () => new Date(),
}

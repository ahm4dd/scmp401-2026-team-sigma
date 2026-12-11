import { b } from './no-circular.b.js'

export const a = (): number => b() + 1

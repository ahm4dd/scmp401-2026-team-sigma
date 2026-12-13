import { a } from './no-circular.a.js'

export const b = (): number => a() - 1

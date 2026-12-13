import 'reflect-metadata'

declare global {
  var e2ePrefix: string
}

process.env['NODE_ENV'] = 'test'
globalThis.e2ePrefix = `e2e_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

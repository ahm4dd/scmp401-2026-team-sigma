import { CLS_ID, ClsServiceManager } from 'nestjs-cls'
import { describe, expect, it } from 'vitest'

import { createLoggerParams } from './logger.config.js'

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DestinationStream } from 'pino'
import type { Options } from 'pino-http'

function pinoOptions(destination?: DestinationStream): Options {
  const { pinoHttp } = createLoggerParams('info', 'development', destination)
  const options: unknown = Array.isArray(pinoHttp) ? pinoHttp[0] : pinoHttp
  return options as Options
}

function inClsContext<T>(requestId: string, fn: () => T): T {
  const cls = ClsServiceManager.getClsService()
  return cls.run(() => {
    cls.set(CLS_ID, requestId)
    return fn()
  })
}

const req = {} as IncomingMessage
const res = {} as ServerResponse

describe('logger config request id wiring (Rule 02, issue #75)', () => {
  it('pino-http reads the request id from CLS instead of generating one', () => {
    const { genReqId } = pinoOptions()

    const id = inClsContext('req_from_cls', () => genReqId?.(req, res))

    expect(id).toBe('req_from_cls')
  })

  it('fails loudly when RequestContextMiddleware did not open a CLS context', () => {
    const { genReqId } = pinoOptions()

    expect(() => genReqId?.(req, res)).toThrow(/RequestContextMiddleware must run first/u)
  })

  it('adds requestId from CLS to every line logged inside a request, and nothing outside one', () => {
    const { mixin } = pinoOptions()
    const logger = {} as never

    expect(inClsContext('req_mixin', () => mixin?.({}, 30, logger))).toStrictEqual({
      requestId: 'req_mixin',
    })
    expect(inClsContext('', () => mixin?.({}, 30, logger))).toStrictEqual({})
    expect(mixin?.({}, 30, logger)).toStrictEqual({})
  })

  it('writes to the given destination stream when one is passed', () => {
    const destination: DestinationStream = { write: () => undefined }

    const { pinoHttp } = createLoggerParams('info', 'development', destination)

    expect(Array.isArray(pinoHttp)).toBe(true)
    expect(createLoggerParams('info', 'development').pinoHttp).not.toBeInstanceOf(Array)
  })

  it('stays silent under NODE_ENV=test', () => {
    const { pinoHttp } = createLoggerParams('info', 'test')

    expect((pinoHttp as Options).level).toBe('silent')
  })
})

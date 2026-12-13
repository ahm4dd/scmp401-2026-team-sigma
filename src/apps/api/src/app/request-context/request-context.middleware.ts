import { CLS_ID, ClsMiddleware } from 'nestjs-cls'

import { REQUEST_ID_HEADER, resolveRequestId } from './request-id.js'

import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'
import type { IncomingMessage } from 'node:http'

const rejectedClientRequestIds = new WeakMap<IncomingMessage, string>()

/** The length-capped client value replaced on this request, if any (for logging only). */
export function getRejectedClientRequestId(req: IncomingMessage): string | undefined {
  return rejectedClientRequestIds.get(req)
}

/**
 * RequestContextMiddleware (Rule 02, step 1): the single source of the request id.
 *
 * It opens the nestjs-cls context, resolves the id once (`resolveRequestId`),
 * stores it as the CLS id, overwrites the inbound header with it and sets the
 * `X-Request-Id` response header. pino-http (`genReqId`), the pino `mixin` and
 * `ProblemDetailsFilter` all read the CLS id; none of them generate one.
 *
 * `configureApp()` mounts it with `app.use()` as the first middleware, so it
 * runs before every other middleware — body-parser, helmet, CORS, the Scalar
 * docs and Nest's module middleware (nestjs-pino) — on every path, prefixed or
 * not. body-parser keeps the context: raw-body binds its callbacks to the
 * calling async context.
 */
export function createRequestContextMiddleware(): ClsMiddleware['use'] {
  const middleware = new ClsMiddleware({
    generateId: false,
    setup: (cls: ClsService, req: Request, res: Response) => {
      const { requestId, rejectedClientValue } = resolveRequestId(req.headers[REQUEST_ID_HEADER])
      cls.set(CLS_ID, requestId)
      req.headers[REQUEST_ID_HEADER] = requestId
      res.setHeader('X-Request-Id', requestId)
      if (rejectedClientValue !== undefined) {
        rejectedClientRequestIds.set(req, rejectedClientValue)
      }
    },
  })
  return middleware.use
}

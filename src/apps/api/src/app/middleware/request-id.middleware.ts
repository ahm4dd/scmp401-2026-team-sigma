import { Injectable } from '@nestjs/common'
import { ClsService } from 'nestjs-cls'

import type { NestMiddleware } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  constructor(private readonly cls: ClsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.headers['x-request-id']
    const requestId =
      this.cls.getId() ||
      (typeof incoming === 'string' && incoming.trim().length > 0
        ? incoming.trim()
        : `req_${globalThis.crypto.randomUUID()}`)

    req.headers['x-request-id'] = requestId
    res.setHeader('X-Request-Id', requestId)
    next()
  }
}

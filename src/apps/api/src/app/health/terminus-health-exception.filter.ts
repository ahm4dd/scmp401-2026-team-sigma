import { Catch, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common'
import { ClsService } from 'nestjs-cls'

import { REQUEST_ID_HEADER, resolveRequestId } from '@/app/request-context/request-id.js'

import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common'
import type { Request, Response } from 'express'

/**
 * Preserves @nestjs/terminus's 503 Service Unavailable HealthCheckResult payload
 * on the operational readiness probe (/health/ready) instead of letting the global
 * ProblemDetailsFilter convert it into a 500 ERR_INTERNAL.
 */
@Injectable()
@Catch(ServiceUnavailableException)
export class TerminusHealthExceptionFilter implements ExceptionFilter {
  readonly #logger = new Logger(TerminusHealthExceptionFilter.name)

  constructor(private readonly cls: ClsService) {}

  catch(exception: ServiceUnavailableException, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const request = http.getRequest<Request>()
    const response = http.getResponse<Response>()

    const clsId: unknown = this.cls.getId()
    const requestId =
      typeof clsId === 'string' && clsId.length > 0
        ? clsId
        : resolveRequestId(request.headers[REQUEST_ID_HEADER]).requestId

    const rawUrl = request.originalUrl || request.url || '/health/ready'
    const queryIndex = rawUrl.indexOf('?')
    const path = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex)

    this.#logger.warn(`${request.method} ${path} 503 readiness check failed requestId=${requestId}`)

    response.setHeader('X-Request-Id', requestId)
    response.setHeader('Cache-Control', 'no-store')
    response.status(503).json(exception.getResponse())
  }
}

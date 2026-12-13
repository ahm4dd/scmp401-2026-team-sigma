import { Controller, Get, Module, Req, Res } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { configureApp } from '@/create-app.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Request, Response } from 'express'

@Public()
@Controller('security-probe')
class SecurityProbeController {
  @Get('issue-cookies')
  issueCookies(@Res({ passthrough: true }) res: Response) {
    res.cookie('signed_probe', 'trusted-value', {
      httpOnly: true,
      sameSite: 'strict',
      signed: true,
    })
    res.cookie('sigma_csrf', 'csrf-double-submit-123', {
      httpOnly: false,
      sameSite: 'strict',
    })
    return { issued: true }
  }

  @Get('inspect-cookies')
  inspectCookies(@Req() req: Request) {
    const signedCookies = (req.signedCookies ?? {}) as Record<string, unknown>
    const cookies = (req.cookies ?? {}) as Record<string, unknown>
    return {
      signedProbe: signedCookies['signed_probe'] ?? null,
      csrfCookie: cookies['sigma_csrf'] ?? null,
    }
  }
}

@Module({
  imports: [AppModule],
  controllers: [SecurityProbeController],
})
class SecurityProbeModule {}

function cookiePair(setCookies: readonly string[], prefix: string): string {
  const header = setCookies.find((cookie) => cookie.startsWith(prefix))
  if (!header) {
    throw new Error(`Expected Set-Cookie header starting with ${prefix}`)
  }
  return header.split(';')[0] ?? header
}

describe('http cookie signing, CSRF cookie access, and CSP headers (M5, M8)', () => {
  const previousCookieSecret = process.env['COOKIE_SECRET']
  let app: NestExpressApplication

  beforeAll(async () => {
    process.env['COOKIE_SECRET'] = 'e2e-cookie-secret-at-least-32-characters-long'

    const moduleRef = await Test.createTestingModule({
      imports: [SecurityProbeModule],
    }).compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(app)
    await app.init()
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (previousCookieSecret === undefined) {
      delete process.env['COOKIE_SECRET']
    } else {
      process.env['COOKIE_SECRET'] = previousCookieSecret
    }
  })

  it('wires COOKIE_SECRET into cookieParser while keeping unsigned sigma_csrf readable (M5)', async () => {
    const issueRes = await request(app.getHttpServer())
      .get('/api/v1/security-probe/issue-cookies')
      .expect(200)

    const setCookies = issueRes.headers['set-cookie'] as unknown as string[]
    expect(Array.isArray(setCookies)).toBe(true)

    const signedCookieHeader = setCookies.find((cookie) => cookie.startsWith('signed_probe='))
    const csrfCookieHeader = setCookies.find((cookie) => cookie.startsWith('sigma_csrf='))
    expect(signedCookieHeader).toBeDefined()
    expect(csrfCookieHeader).toBeDefined()
    // Signed cookie carries HMAC signature prefix "s%3A"
    expect(signedCookieHeader).toContain('s%3A')
    // Unsigned CSRF cookie stays directly readable by the SPA
    expect(csrfCookieHeader).toContain('sigma_csrf=csrf-double-submit-123')

    const cookieHeader = [
      cookiePair(setCookies, 'signed_probe='),
      cookiePair(setCookies, 'sigma_csrf='),
    ].join('; ')

    const inspectRes = await request(app.getHttpServer())
      .get('/api/v1/security-probe/inspect-cookies')
      .set('Cookie', cookieHeader)
      .expect(200)

    expect(inspectRes.body).toEqual({
      signedProbe: 'trusted-value',
      csrfCookie: 'csrf-double-submit-123',
    })

    // Tampering with signed cookie invalidates signature while leaving unsigned CSRF cookie intact
    const tamperedCookieHeader = [
      'signed_probe=s%3Atrusted-value.invalidSignatureTampered',
      'sigma_csrf=csrf-double-submit-123',
    ].join('; ')

    const tamperedRes = await request(app.getHttpServer())
      .get('/api/v1/security-probe/inspect-cookies')
      .set('Cookie', tamperedCookieHeader)
      .expect(200)

    expect(tamperedRes.body).toEqual({
      signedProbe: false,
      csrfCookie: 'csrf-double-submit-123',
    })
  })

  it('emits object-src none and frame-ancestors none in non-production CSP headers (M8)', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200)

    const csp = res.headers['content-security-policy']
    expect(csp).toBeDefined()
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
  })
})

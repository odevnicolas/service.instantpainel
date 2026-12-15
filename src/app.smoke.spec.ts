import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from './app.module';
import { setupApp } from './app.setup';
import { env } from './env';

// sanitize-html pulls an ESM-only parser that plain `npx jest` (CommonJS) can't load; no route here sanitizes HTML
jest.mock('sanitize-html', () => (html: string) => html);

/**
 * Boots the whole app (DI, guards, filters, HTTP setup) and only calls routes that answer before any database
 * access: the unit env points DATABASE_URL at a closed local port, never at a real database.
 */
describe('App (smoke, no database)', () => {
  let app: NestExpressApplication;
  let http: App;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = setupApp(module.createNestApplication<NestExpressApplication>());
    app.useLogger(false);
    await app.init();
    http = app.getHttpServer();
  });
  afterAll(() => app.close());

  it('requires a token on private routes', async () => {
    await request(http).get('/me').expect(401);
    await request(http).post('/uploads').expect(401);
    await request(http)
      .get('/me')
      .set('authorization', 'Bearer not.a.jwt')
      .expect(401);
  });

  it('sends hardening headers, no X-Powered-By, and CORS only for the frontends', async () => {
    const res = await request(http)
      .get('/me')
      .set('origin', 'https://painel.example.com');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['access-control-allow-origin']).toBe(
      'https://painel.example.com',
    );
    const other = await request(http)
      .get('/me')
      .set('origin', 'https://evil.example.com');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses compressed bodies', async () => {
    await request(http)
      .post('/auth/login')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send(Buffer.from([0x1f, 0x8b, 0x08, 0x00]))
      .expect(415);
  });

  it('login throttle counts the client sent by a BFF with the key, not its IP', async () => {
    const bff = (ip: string) => ({
      'x-internal-key': env.INTERNAL_PROXY_KEY!,
      'x-client-ip': ip,
    });
    // Invalid bodies stop at validation (400), after the throttler: no database involved
    for (let i = 0; i < 5; i++)
      await request(http)
        .post('/auth/login')
        .set(bff('198.51.100.1'))
        .send({})
        .expect(400);
    await request(http)
      .post('/auth/login')
      .set(bff('198.51.100.1'))
      .send({})
      .expect(429);
    // Another client behind the same BFF is not blocked
    await request(http)
      .post('/auth/login')
      .set(bff('198.51.100.2'))
      .send({})
      .expect(400);
    // A forged X-Client-IP without the key counts as the caller's own IP
    await request(http)
      .post('/auth/login')
      .set({ 'x-internal-key': 'wrong', 'x-client-ip': '198.51.100.3' })
      .send({})
      .expect(400);
  });
});

import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../prisma.service';
import { AuthService } from './auth.service';
import type { LoginLimiter } from './login-limiter';

const DAY = 86_400;

describe('AuthService.reissue (POST /me/password keeps this session)', () => {
  const jwt = new JwtService({
    secret: 'unit-test-secret',
    signOptions: { algorithm: 'HS256' },
  });
  const service = new AuthService({} as PrismaService, jwt, {} as LoginLimiter);
  const now = 1_800_000_000;
  const decode = (token: string) =>
    jwt.decode<{ sub: string; sv: number; iat: number; exp: number }>(token);

  it('keeps what is left of a "Lembrar login" session, with the new version', async () => {
    const { token, expiresIn } = await service.reissue(
      { id: 'u1', sessionVersion: 3, tokenExp: now + 20 * DAY },
      now,
    );
    expect(expiresIn).toBe(20 * DAY);
    expect(expiresIn).toBeGreaterThan(DAY / 2); // the BFF keeps the cookie persistent
    const payload = decode(token);
    expect(payload.sub).toBe('u1');
    expect(payload.sv).toBe(3);
    expect(payload.exp - payload.iat).toBe(20 * DAY);
  });

  it('a work-day session stays at or under 12h (browser-session cookie)', async () => {
    const short = await service.reissue(
      { id: 'u1', sessionVersion: 1, tokenExp: now + 3 * 3600 },
      now,
    );
    expect(short.expiresIn).toBe(3 * 3600);
    // Unknown expiry: 12h, never more
    const unknown = await service.reissue({ id: 'u1', sessionVersion: 1 }, now);
    expect(unknown.expiresIn).toBe(DAY / 2);
  });

  it('clamps to at least a minute and at most 30 days', async () => {
    const expired = await service.reissue(
      { id: 'u1', sessionVersion: 1, tokenExp: now - 10 },
      now,
    );
    expect(expired.expiresIn).toBe(60);
    const far = await service.reissue(
      { id: 'u1', sessionVersion: 1, tokenExp: now + 400 * DAY },
      now,
    );
    expect(far.expiresIn).toBe(30 * DAY);
  });
});

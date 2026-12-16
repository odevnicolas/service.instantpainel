import { JwtService } from '@nestjs/jwt';
import {
  clientTracker,
  safeEqual,
  trustedClientIp,
  userTracker,
  verifiedSubject,
} from './client-ip';

const KEY = 'k'.repeat(40);
const SECRET = 'jwt-secret-for-unit-tests-0123456789abcdef';
const signer = new JwtService({
  secret: SECRET,
  signOptions: { algorithm: 'HS256' },
});
const signed = (payload: object, expiresIn = 3600) =>
  signer.sign(payload, { expiresIn });
const req = (
  headers: Record<string, string | undefined> = {},
  ip = '203.0.113.9',
) => ({ ip, headers });
const jwt = (payload: object) =>
  [
    'eyJhbGciOiJIUzI1NiJ9',
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    'signature',
  ].join('.');

describe('safeEqual', () => {
  it('compares strings of any length in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', 'x')).toBe(false);
  });
});

describe('clientTracker / trustedClientIp', () => {
  it('uses the socket/proxy IP when no key is configured (previous behaviour)', () => {
    const r = req({ 'x-internal-key': KEY, 'x-client-ip': '198.51.100.7' });
    expect(clientTracker(r, undefined)).toBe('203.0.113.9');
    expect(trustedClientIp(r, undefined)).toBeUndefined();
  });

  it('trusts X-Client-IP only with the right key', () => {
    const ok = req({ 'x-internal-key': KEY, 'x-client-ip': '198.51.100.7' });
    expect(clientTracker(ok, KEY)).toBe('198.51.100.7');
    expect(trustedClientIp(ok, KEY)).toBe('198.51.100.7');

    const wrong = req({ 'x-internal-key': 'nope', 'x-client-ip': '1.2.3.4' });
    expect(clientTracker(wrong, KEY)).toBe('203.0.113.9');
    expect(trustedClientIp(wrong, KEY)).toBeUndefined();

    const missingKey = req({ 'x-client-ip': '1.2.3.4' });
    expect(clientTracker(missingKey, KEY)).toBe('203.0.113.9');
  });

  it('ignores an X-Client-IP that is not an IP address', () => {
    const r = req({ 'x-internal-key': KEY, 'x-client-ip': '1.2.3.4, 5.6.7.8' });
    expect(clientTracker(r, KEY)).toBe('203.0.113.9');
    expect(
      clientTracker(req({ 'x-internal-key': KEY, 'x-client-ip': 'evil' }), KEY),
    ).toBe('203.0.113.9');
  });

  it('groups IPv6 clients by /64, like the throttler default', () => {
    const a = req({
      'x-internal-key': KEY,
      'x-client-ip': '2001:db8:1:2:aaaa::1',
    });
    const b = req({
      'x-internal-key': KEY,
      'x-client-ip': '2001:db8:1:2:bbbb::9',
    });
    expect(clientTracker(a, KEY)).toBe(clientTracker(b, KEY));
  });
});

describe('userTracker (runs before the AuthGuard: only verified tokens pick a user bucket)', () => {
  const bearer = (token: string) => req({ authorization: `Bearer ${token}` });

  it('keys a valid, unexpired HS256 token by its user', () => {
    expect(userTracker(bearer(signed({ sub: 'user-1' })), KEY, SECRET)).toBe(
      'u:user-1',
    );
  });

  it("ignores a token with a forged signature (another user's sub)", () => {
    const [head, , sig] = signed({ sub: 'attacker' }).split('.');
    const victim = Buffer.from(JSON.stringify({ sub: 'victim' })).toString(
      'base64url',
    );
    expect(userTracker(bearer(`${head}.${victim}.${sig}`), KEY, SECRET)).toBe(
      '203.0.113.9',
    );
    // Signed with another secret
    const other = new JwtService({ secret: 'x'.repeat(40) }).sign({
      sub: 'victim',
    });
    expect(userTracker(bearer(other), KEY, SECRET)).toBe('203.0.113.9');
    // alg none
    expect(
      userTracker(
        bearer(`${jwt({ sub: 'victim' }).split('.').slice(0, 2).join('.')}.`),
        KEY,
        SECRET,
      ),
    ).toBe('203.0.113.9');
  });

  it('ignores an expired token', () => {
    const token = signed({ sub: 'user-1' }, 60);
    const later = Date.now() + 61_000;
    expect(userTracker(bearer(token), KEY, SECRET, later)).toBe('203.0.113.9');
    expect(verifiedSubject(token, SECRET, later)).toBeUndefined();
  });

  it('falls back to the client without a usable token', () => {
    expect(userTracker(req(), KEY, SECRET)).toBe('203.0.113.9');
    expect(
      userTracker(req({ authorization: 'Bearer garbage' }), KEY, SECRET),
    ).toBe('203.0.113.9');
    expect(userTracker(bearer(signed({ sub: 42 })), KEY, SECRET)).toBe(
      '203.0.113.9',
    );
  });
});

import { HttpException } from '@nestjs/common';
import { LOGIN_LOCKED, LoginLimiter, MAX_KEYS } from './login-limiter';

const MIN = 60_000;

function limiter() {
  const l = new LoginLimiter();
  let t = 1_000_000;
  l.now = () => t;
  return { l, advance: (ms: number) => (t += ms) };
}

const status = (fn: () => void) => {
  try {
    fn();
    return 200;
  } catch (e) {
    expect((e as HttpException).message).toBe(LOGIN_LOCKED);
    return (e as HttpException).getStatus();
  }
};

describe('LoginLimiter', () => {
  it('locks an e-mail for a client after 10 failures, for 15 minutes', () => {
    const { l, advance } = limiter();
    for (let i = 0; i < 10; i++) {
      expect(status(() => l.check('a@x.com', 'ip1'))).toBe(200);
      l.fail('a@x.com', 'ip1');
    }
    expect(status(() => l.check('a@x.com', 'ip1'))).toBe(429);
    // Other clients and other e-mails are not affected
    expect(status(() => l.check('a@x.com', 'ip2'))).toBe(200);
    expect(status(() => l.check('b@x.com', 'ip1'))).toBe(200);
    advance(15 * MIN + 1);
    expect(status(() => l.check('a@x.com', 'ip1'))).toBe(200);
  });

  it('a right password clears the client count', () => {
    const { l } = limiter();
    for (let i = 0; i < 9; i++) l.fail('a@x.com', 'ip1');
    l.succeed('a@x.com', 'ip1');
    l.fail('a@x.com', 'ip1');
    expect(status(() => l.check('a@x.com', 'ip1'))).toBe(200);
  });

  it('locks an account guessed from many clients (100 failures per hour)', () => {
    const { l, advance } = limiter();
    for (let i = 0; i < 100; i++) l.fail('a@x.com', `ip${i}`);
    expect(status(() => l.check('a@x.com', 'fresh-ip'))).toBe(429);
    advance(60 * MIN + 1);
    expect(status(() => l.check('a@x.com', 'fresh-ip'))).toBe(200);
  });

  it('counts unknown e-mails the same way (no hint of which exist)', () => {
    const { l } = limiter();
    for (let i = 0; i < 10; i++) l.fail('ghost@x.com', 'ip1');
    expect(status(() => l.check('ghost@x.com', 'ip1'))).toBe(429);
  });

  it('a flood of random e-mails stays bounded without lifting active account locks', () => {
    const { l } = limiter();
    for (let i = 0; i < 100; i++) l.fail('target@x.com', `ip${i}`);
    expect(status(() => l.check('target@x.com', 'fresh-ip'))).toBe(429);
    for (let i = 0; i < MAX_KEYS; i++) l.fail(`random${i}@x.com`, 'bot');
    expect(l.size).toBeLessThanOrEqual(MAX_KEYS);
    expect(status(() => l.check('target@x.com', 'fresh-ip'))).toBe(429);
  });
});

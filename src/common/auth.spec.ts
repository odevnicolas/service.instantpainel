import { impersonationAllowed } from './auth';

describe('impersonationAllowed ("Logar como" still honoured?)', () => {
  const target = { managerId: 'reseller-1' };

  it('admins: while active', () => {
    expect(
      impersonationAllowed(
        { role: 'ADMIN', status: 'ACTIVE' },
        'admin',
        target,
      ),
    ).toBe(true);
    expect(
      impersonationAllowed(
        { role: 'ADMIN', status: 'SUSPENDED' },
        'admin',
        target,
      ),
    ).toBe(false);
  });

  it('resellers: only while active and still managing the user', () => {
    const reseller = { role: 'RESELLER' as const, status: 'ACTIVE' };
    expect(impersonationAllowed(reseller, 'reseller-1', target)).toBe(true);
    expect(impersonationAllowed(reseller, 'reseller-2', target)).toBe(false);
    expect(
      impersonationAllowed(
        { role: 'RESELLER', status: 'SUSPENDED' },
        'reseller-1',
        target,
      ),
    ).toBe(false);
  });

  it('no impersonator (deleted) or demoted to client: refused', () => {
    expect(impersonationAllowed(null, 'gone', target)).toBe(false);
    expect(
      impersonationAllowed(
        { role: 'CLIENT', status: 'ACTIVE' },
        'reseller-1',
        target,
      ),
    ).toBe(false);
  });
});

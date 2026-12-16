import { corsOrigins } from './app.setup';
import { intId, password } from './common/zod';
import { env, envWarnings } from './env';
import { reservationDateAllowed, reservationSchema } from './menus/menu.schema';
import { file } from './common/files';

describe('env', () => {
  it('reads the optional security settings with compatible defaults', () => {
    expect(env.INTERNAL_PROXY_KEY).toHaveLength(39);
    expect(env.PLATE_CODE_LENGTH).toBe(4);
    expect(env.RESELLER_LINK_ENABLED).toBe(true);
  });

  it('warns (never fails) about risky settings', () => {
    const warnings = envWarnings({
      ...env,
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      APP_URL: 'http://painel.example.com',
      DATABASE_URL: 'postgresql://u:p@db.example.com:5432/x',
    });
    expect(warnings.join('\n')).toMatch(/JWT_SECRET/);
    expect(warnings.join('\n')).toMatch(/APP_URL uses http/);
    expect(warnings.join('\n')).toMatch(/sslmode/);
    expect(
      envWarnings({
        ...env,
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@postgres.railway.internal:5432/x',
      }).join('\n'),
    ).not.toMatch(/sslmode/);
  });
});

describe('corsOrigins', () => {
  it('keeps only origins (LINKS_URL carries a path)', () => {
    expect(
      corsOrigins([
        'https://painel.example.com',
        'https://painel.example.com/l',
        'https://menu.example.com',
      ]),
    ).toEqual(['https://painel.example.com', 'https://menu.example.com']);
  });
});

describe('validators', () => {
  it('new passwords fit in bcrypt (72 bytes)', () => {
    expect(password.safeParse('a'.repeat(72)).success).toBe(true);
    expect(password.safeParse('a'.repeat(73)).success).toBe(false);
    expect(password.safeParse('ç'.repeat(37)).success).toBe(false); // 74 bytes
    expect(password.safeParse('curta').success).toBe(false);
  });

  it('route ids are positive int32', () => {
    expect(intId.parse('12')).toBe(12);
    for (const bad of ['0', '-1', '1e3', '12abc', '2147483648', '99999999999'])
      expect(intId.safeParse(bad).success).toBe(false);
  });

  it('page/menu files must be this API uploads', () => {
    const id = '3f2b8c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f';
    expect(file.safeParse(`${env.PUBLIC_URL}/uploads/${id}.png`).success).toBe(
      true,
    );
    expect(
      file.safeParse(`${env.PUBLIC_URL}/uploads/%2e%2e/r/ABCD`).success,
    ).toBe(false);
  });

  it('reservations: from today up to a year ahead', () => {
    const now = new Date('2026-12-14T15:00:00Z');
    expect(reservationDateAllowed('2026-12-14', now)).toBe(true);
    expect(reservationDateAllowed('2027-12-15', now)).toBe(true);
    expect(reservationDateAllowed('2026-12-13', now)).toBe(false);
    expect(reservationDateAllowed('2027-12-16', now)).toBe(false);
    expect(
      reservationSchema.safeParse({
        table: 'GZPZ',
        date: '9999-12-31',
        name: 'Ana',
        message: 'Parabéns',
      }).success,
    ).toBe(false);
  });
});

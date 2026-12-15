import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../prisma.service';
import { AuthGuard, type AuthUser } from './auth';

const SECRET = 'guard-test-secret-0123456789abcdefghij';
const jwt = new JwtService({
  secret: SECRET,
  signOptions: { algorithm: 'HS256' },
});

type Row = {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'RESELLER' | 'CLIENT';
  status: 'ACTIVE' | 'SUSPENDED';
  managerId: string | null;
  erpRole: null;
  sessionVersion: number;
};
const row = (over: Partial<Row>): Row => ({
  id: 'u1',
  email: 'u1@x.com',
  name: 'U1',
  role: 'CLIENT',
  status: 'ACTIVE',
  managerId: null,
  erpRole: null,
  sessionVersion: 0,
  ...over,
});

function setup(users: Row[]) {
  const prisma = {
    user: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(users.find((u) => u.id === where.id) ?? null),
      ),
    },
  } as unknown as PrismaService;
  const guard = new AuthGuard(
    new JwtService({ secret: SECRET }),
    prisma,
    new Reflector(),
  );
  const run = async (payload: object) => {
    const req: { headers: Record<string, string>; user?: AuthUser } = {
      headers: {
        authorization: `Bearer ${jwt.sign(payload, { expiresIn: 3600 })}`,
      },
    };
    const ctx = {
      getHandler: () => function handler() {},
      getClass: () => class Ctrl {},
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    await guard.canActivate(ctx);
    return req.user!;
  };
  return { run };
}

describe('AuthGuard: sessionVersion (BE-06)', () => {
  it('accepts a legacy token without sv while the user is still on version 0', async () => {
    const { run } = setup([row({})]);
    await expect(run({ sub: 'u1' })).resolves.toMatchObject({
      id: 'u1',
      sessionVersion: 0,
    });
  });

  it('rejects the legacy token once the version moved to 1, accepts sv=1', async () => {
    const { run } = setup([row({ sessionVersion: 1 })]);
    await expect(run({ sub: 'u1' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(run({ sub: 'u1', sv: 0 })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(run({ sub: 'u1', sv: 1 })).resolves.toMatchObject({
      id: 'u1',
    });
  });

  it('impersonation: needs both sv (target) and asv (whoever started it) current', async () => {
    const users = [
      row({ id: 'client', managerId: 'reseller', sessionVersion: 2 }),
      row({ id: 'reseller', role: 'RESELLER', sessionVersion: 5 }),
    ];
    const { run } = setup(users);
    await expect(
      run({ sub: 'client', sv: 2, imp: 'reseller', asv: 5 }),
    ).resolves.toMatchObject({ id: 'client', impersonatorId: 'reseller' });
    // The reseller ended their sessions ("sair de todos"): their impersonations end too
    await expect(
      run({ sub: 'client', sv: 2, imp: 'reseller', asv: 4 }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Legacy impersonation token (no asv) after the reseller's version moved
    await expect(
      run({ sub: 'client', sv: 2, imp: 'reseller' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // The client changed their password: the impersonation token (old sv) is dead
    await expect(
      run({ sub: 'client', sv: 1, imp: 'reseller', asv: 5 }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('keeps rejecting suspended users', async () => {
    const { run } = setup([row({ status: 'SUSPENDED' })]);
    await expect(run({ sub: 'u1', sv: 0 })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

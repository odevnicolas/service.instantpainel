import type { PrismaService } from '../prisma.service';
import { AuditService, sanitizeMeta } from './audit.service';

describe('sanitizeMeta', () => {
  it('drops secret-looking keys at any depth and keeps the rest', () => {
    expect(
      sanitizeMeta({
        count: 3,
        password: 'x',
        nested: {
          token: 't',
          claimKey: 'k',
          passwordHash: 'h',
          ok: true,
          list: [{ Authorization: 'Bearer x', n: 1 }],
        },
      }),
    ).toEqual({ count: 3, nested: { ok: true, list: [{ n: 1 }] } });
  });

  it('caps strings, arrays and depth; turns dates into ISO strings', () => {
    const out = sanitizeMeta({
      long: 'a'.repeat(2000),
      many: Array.from({ length: 200 }, (_, i) => i),
      deep: { a: { b: { c: { d: { e: 1 } } } } },
      at: new Date('2026-12-14T00:00:00Z'),
      nan: Number.NaN,
    }) as Record<string, unknown>;
    expect((out.long as string).length).toBe(500);
    expect((out.many as number[]).length).toBe(50);
    expect(out.deep).toEqual({ a: { b: { c: null } } });
    expect(out.at).toBe('2026-12-14T00:00:00.000Z');
    expect(out.nan).toBeNull();
  });
});

describe('AuditService.record', () => {
  const make = (create: jest.Mock) => {
    const service = new AuditService({
      auditLog: { create },
    } as unknown as PrismaService);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    return service;
  };

  it('writes actor, impersonator, target, ip and sanitized meta', async () => {
    const create = jest.fn().mockResolvedValue({});
    await make(create).record({
      action: 'USER_LINK_ACCEPT',
      actor: { id: 'u1', impersonatorId: 'admin' },
      targetType: 'LinkRequest',
      targetId: 'lr1',
      ip: '198.51.100.7',
      meta: { managerId: 'r1', token: 'secret' },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        action: 'USER_LINK_ACCEPT',
        actorId: 'u1',
        impersonatorId: 'admin',
        targetType: 'LinkRequest',
        targetId: 'lr1',
        ip: '198.51.100.7',
        meta: { managerId: 'r1' },
      },
    });
  });

  it('is fail-safe: a failing write never throws into the request', async () => {
    const create = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(make(create).record({ action: 'X' })).resolves.toBeUndefined();
  });
});

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import type { PrismaService } from '../prisma.service';
import {
  LINK_REQUEST_DAYS,
  LinkRequestsService,
  eligibleForRequest,
} from './link-requests.service';
import { securityChanges } from './users.controller';

type U = {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'RESELLER' | 'CLIENT';
  status: 'ACTIVE' | 'SUSPENDED';
  erpRole: string | null;
  managerId: string | null;
};
type LR = {
  id: string;
  requesterId: string;
  targetId: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELED';
  expiresAt: Date;
  respondedAt: Date | null;
  createdAt: Date;
};
type Where = Record<string, unknown>;

/** Minimal in-memory stand-in for the Prisma calls the service makes (no database). */
function fakeDb(users: U[]) {
  const requests: LR[] = [];
  let seq = 0;
  const matches = (r: Record<string, unknown>, where: Where) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const cond = v as { not?: unknown; gt?: Date };
        if ('not' in cond) return r[k] !== cond.not;
        if ('gt' in cond) return (r[k] as Date) > cond.gt!;
      }
      return r[k] === v;
    });
  const db = {
    user: {
      findUnique: ({ where }: { where: { email?: string; id?: string } }) =>
        Promise.resolve(
          users.find((u) =>
            where.email ? u.email === where.email : u.id === where.id,
          ) ?? null,
        ),
      updateMany: ({ where, data }: { where: Where; data: Partial<U> }) => {
        const hit = users.filter((u) => matches(u, where));
        hit.forEach((u) => Object.assign(u, data));
        return Promise.resolve({ count: hit.length });
      },
    },
    linkRequest: {
      create: ({
        data,
      }: {
        data: Pick<LR, 'requesterId' | 'targetId' | 'expiresAt'>;
      }) => {
        const r: LR = {
          id: `lr${++seq}`,
          status: 'PENDING',
          respondedAt: null,
          createdAt: new Date(),
          ...data,
        };
        requests.push(r);
        return Promise.resolve(r);
      },
      updateMany: ({ where, data }: { where: Where; data: Partial<LR> }) => {
        const hit = requests.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: hit.length });
      },
      findFirst: ({ where }: { where: Where }) => {
        const r = requests.find((x) => matches(x, where));
        if (!r) return Promise.resolve(null);
        const requester = users.find((u) => u.id === r.requesterId)!;
        return Promise.resolve({
          ...r,
          requester: { role: requester.role, status: requester.status },
        });
      },
      findMany: ({ where }: { where: Where }) =>
        Promise.resolve(
          requests
            .filter((r) => matches(r, where))
            .map((r) => {
              const pick = (id: string) => {
                const u = users.find((x) => x.id === id)!;
                return { id: u.id, name: u.name, email: u.email };
              };
              return {
                id: r.id,
                createdAt: r.createdAt,
                expiresAt: r.expiresAt,
                requester: pick(r.requesterId),
                target: pick(r.targetId),
              };
            }),
        ),
    },
    // Atomic in the real thing; here the callback just runs against the same store
    $transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  return { db: db as unknown as PrismaService, requests };
}

const user = (over: Partial<U> & Pick<U, 'id'>): U => ({
  email: `${over.id}@x.com`,
  name: over.id,
  role: 'CLIENT',
  status: 'ACTIVE',
  erpRole: null,
  managerId: null,
  ...over,
});
const auth = (u: U, impersonatorId?: string): AuthUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  managerId: u.managerId,
  erpRole: null,
  sessionVersion: 0,
  impersonatorId,
});

function setup() {
  const reseller = user({ id: 'reseller', role: 'RESELLER' });
  const reseller2 = user({ id: 'reseller2', role: 'RESELLER' });
  const free = user({ id: 'free' });
  const managed = user({ id: 'managed', managerId: 'reseller2' });
  const staff = user({ id: 'staff', erpRole: 'CUTTING' });
  const { db, requests } = fakeDb([reseller, reseller2, free, managed, staff]);
  const service = new LinkRequestsService(db);
  const now = new Date('2026-12-14T12:00:00Z');
  service.now = () => now;
  return { service, requests, reseller, reseller2, free, managed, staff, now };
}

describe('LinkRequestsService (BE-02 consent flow)', () => {
  it('asks only for free clients outside production; the caller answers the same either way', async () => {
    const { service, requests, reseller, now } = setup();
    expect(await service.request(auth(reseller), 'free@x.com')).toBe('free');
    expect(requests).toHaveLength(1);
    expect(requests[0].expiresAt.getTime() - now.getTime()).toBe(
      LINK_REQUEST_DAYS * 86_400_000,
    );
    // Not eligible: nothing is created, nothing tells why
    for (const email of [
      'ghost@x.com',
      'managed@x.com',
      'staff@x.com',
      'reseller2@x.com',
      'reseller@x.com',
    ])
      expect(await service.request(auth(reseller), email)).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it('asking again renews the pending request instead of duplicating it', async () => {
    const { service, requests, reseller } = setup();
    await service.request(auth(reseller), 'free@x.com');
    const later = new Date('2026-12-20T12:00:00Z');
    service.now = () => later;
    await service.request(auth(reseller), 'free@x.com');
    expect(requests).toHaveLength(1);
    expect(requests[0].expiresAt.getTime()).toBe(
      later.getTime() + 7 * 86_400_000,
    );
  });

  it('accept: the requester becomes the manager and other pending requests are canceled', async () => {
    const { service, requests, reseller, reseller2, free } = setup();
    await service.request(auth(reseller), 'free@x.com');
    await service.request(auth(reseller2), 'free@x.com');
    const [first, second] = requests;
    await expect(service.accept(auth(free), first.id)).resolves.toBe(
      'reseller',
    );
    expect(free.managerId).toBe('reseller');
    expect(first.status).toBe('ACCEPTED');
    expect(second.status).toBe('CANCELED');
    // Already managed: a second acceptance can't happen
    await expect(service.accept(auth(free), second.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('accept refuses expired, foreign, impersonated and no-longer-eligible cases', async () => {
    const { service, requests, reseller, free, managed } = setup();
    await service.request(auth(reseller), 'free@x.com');
    const [r] = requests;
    // Someone else's request
    await expect(service.accept(auth(managed), r.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // "Logar como" can't consent for the user
    await expect(
      service.accept(auth(free, 'admin'), r.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Requester suspended meanwhile
    reseller.status = 'SUSPENDED';
    await expect(service.accept(auth(free), r.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    reseller.status = 'ACTIVE';
    // Became managed by someone else meanwhile (guarded in the same statement)
    free.managerId = 'reseller2';
    await expect(service.accept(auth(free), r.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(free.managerId).toBe('reseller2');
    free.managerId = null;
    // Expired
    service.now = () => new Date('2027-01-01T00:00:00Z');
    await expect(service.accept(auth(free), r.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(r.status).toBe('PENDING');
  });

  it('reject (by the user) and cancel (by the requester) only touch pending requests of theirs', async () => {
    const { service, requests, reseller, reseller2, free } = setup();
    await service.request(auth(reseller), 'free@x.com');
    await service.request(auth(reseller2), 'free@x.com');
    const [a, b] = requests;
    await service.reject(auth(free), a.id);
    expect(a.status).toBe('REJECTED');
    await expect(service.reject(auth(free), a.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.cancel(auth(reseller), b.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await service.cancel(auth(reseller2), b.id);
    expect(b.status).toBe('CANCELED');
    expect(free.managerId).toBeNull();
  });

  it('lists incoming (user) and outgoing (requester) pending requests', async () => {
    const { service, reseller, free } = setup();
    await service.request(auth(reseller), 'free@x.com');
    const incoming = await service.incoming(auth(free));
    expect(incoming.items).toHaveLength(1);
    expect(incoming.items[0].requester).toEqual({
      id: 'reseller',
      name: 'reseller',
      email: 'reseller@x.com',
    });
    const outgoing = await service.outgoing(auth(reseller));
    expect(outgoing.items[0].target).toEqual({
      id: 'free',
      name: 'free',
      email: 'free@x.com',
    });
  });

  it('eligibility rule', () => {
    expect(
      eligibleForRequest('r', {
        id: 'u',
        role: 'CLIENT',
        erpRole: null,
        managerId: null,
      }),
    ).toBe(true);
    expect(
      eligibleForRequest('r', {
        id: 'r',
        role: 'CLIENT',
        erpRole: null,
        managerId: null,
      }),
    ).toBe(false);
    expect(eligibleForRequest('r', null)).toBe(false);
  });
});

describe('securityChanges (sessionVersion bump on PATCH /users/:id)', () => {
  const current = { role: 'CLIENT', erpRole: null };
  it('counts only real changes of password, role or erpRole', () => {
    expect(securityChanges(current, {})).toEqual([]);
    expect(securityChanges(current, { role: 'CLIENT', erpRole: null })).toEqual(
      [],
    );
    expect(securityChanges(current, { password: 'nova-senha' })).toEqual([
      'password',
    ]);
    expect(
      securityChanges(current, { role: 'RESELLER', erpRole: 'ORDERS' }),
    ).toEqual(['role', 'erpRole']);
  });
});

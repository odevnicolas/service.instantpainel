import {
  CLAIM_REFUSED_CLIENT,
  CLAIM_REFUSED_KEY,
  claimKeyFromText,
  claimKeyMatches,
  claimRefusal,
  hashClaimKey,
  newClaimKey,
  rotateClaimKeys,
  setupUrl,
} from './claim';

const client = { id: 'client', role: 'CLIENT' };
const reseller = { id: 'reseller', role: 'RESELLER' };
const stranger = { id: 'other', role: 'CLIENT' };
const admin = { id: 'admin', role: 'ADMIN' };

describe('claim keys (BE-03)', () => {
  it('draws 96-bit base64url keys and stores only their SHA-256', () => {
    const key = newClaimKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(newClaimKey()).not.toBe(key);
    expect(hashClaimKey(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashClaimKey(key)).not.toContain(key);
  });

  it('matches a key against its hash (timing-safe), nothing else', () => {
    const key = newClaimKey();
    const hash = hashClaimKey(key);
    expect(claimKeyMatches(key, hash)).toBe(true);
    expect(claimKeyMatches(newClaimKey(), hash)).toBe(false);
    expect(claimKeyMatches(undefined, hash)).toBe(false);
    expect(claimKeyMatches('short', hash)).toBe(false);
    expect(claimKeyMatches(key, 'not-a-hash')).toBe(false);
  });

  it('legacy plates (no key, no client) stay open to anyone logged in', () => {
    expect(
      claimRefusal(stranger, { claimKeyHash: null }, null, undefined),
    ).toBeUndefined();
    expect(
      claimRefusal(
        stranger,
        { claimKeyHash: null },
        { clientId: null, clientManagerId: null },
        undefined,
      ),
    ).toBeUndefined();
  });

  it('keyed plates need the right key (admins never)', () => {
    const key = newClaimKey();
    const plate = { claimKeyHash: hashClaimKey(key) };
    expect(claimRefusal(stranger, plate, null, undefined)).toBe(
      CLAIM_REFUSED_KEY,
    );
    expect(claimRefusal(stranger, plate, null, newClaimKey())).toBe(
      CLAIM_REFUSED_KEY,
    );
    expect(claimRefusal(stranger, plate, null, key)).toBeUndefined();
    expect(claimRefusal(admin, plate, null, undefined)).toBeUndefined();
  });

  it("client batches: only that client or the client's manager", () => {
    const batch = { clientId: 'client', clientManagerId: 'reseller' };
    const plate = { claimKeyHash: null };
    expect(claimRefusal(client, plate, batch, undefined)).toBeUndefined();
    expect(claimRefusal(reseller, plate, batch, undefined)).toBeUndefined();
    expect(claimRefusal(stranger, plate, batch, undefined)).toBe(
      CLAIM_REFUSED_CLIENT,
    );
    expect(claimRefusal(admin, plate, batch, undefined)).toBeUndefined();
    // Both rules at once: the right client still needs the key
    const key = newClaimKey();
    expect(
      claimRefusal(
        client,
        { claimKeyHash: hashClaimKey(key) },
        batch,
        undefined,
      ),
    ).toBe(CLAIM_REFUSED_KEY);
    expect(
      claimRefusal(client, { claimKeyHash: hashClaimKey(key) }, batch, key),
    ).toBeUndefined();
  });

  it('carries a valid ?k= to the setup screen, drops anything else', () => {
    expect(setupUrl('https://painel.x', 'ABCD', 'AbCd_1234-xyzWQ0')).toBe(
      'https://painel.x/configurar/ABCD?k=AbCd_1234-xyzWQ0',
    );
    expect(setupUrl('https://painel.x', 'ABCD', undefined)).toBe(
      'https://painel.x/configurar/ABCD',
    );
    expect(setupUrl('https://painel.x', 'ABCD', 'x"><script>')).toBe(
      'https://painel.x/configurar/ABCD',
    );
    expect(setupUrl('https://painel.x', 'ABCD', ['a', 'b'])).toBe(
      'https://painel.x/configurar/ABCD',
    );
  });

  it('reads the key from a pasted plate URL', () => {
    expect(claimKeyFromText('https://painel.x/p/ABCD?k=AbCd_1234-xyzWQ0')).toBe(
      'AbCd_1234-xyzWQ0',
    );
    expect(claimKeyFromText('ABCD')).toBeUndefined();
    expect(claimKeyFromText('https://painel.x/p/ABCD?k=%3Cx')).toBeUndefined();
  });
});

describe('rotateClaimKeys (B2: reprint after the generation screen)', () => {
  type P = {
    code: string;
    batchId: string;
    activatedAt: Date | null;
    claimKeyHash: string | null;
  };
  const fake = (plates: P[], activateDuring?: string) => ({
    plate: {
      findMany: ({ where }: { where: { batchId: string } }) =>
        Promise.resolve(
          plates
            .filter((p) => p.batchId === where.batchId && !p.activatedAt)
            .map(({ code }) => ({ code })),
        ),
      updateMany: ({
        where,
        data,
      }: {
        where: { code: string; batchId: string };
        data: { claimKeyHash: string };
      }) => {
        // Simulates an activation that wins the race right before this write
        if (where.code === activateDuring)
          plates.find((p) => p.code === where.code)!.activatedAt = new Date();
        const hit = plates.filter(
          (p) =>
            p.code === where.code &&
            p.batchId === where.batchId &&
            !p.activatedAt,
        );
        hit.forEach((p) => (p.claimKeyHash = data.claimKeyHash));
        return Promise.resolve({ count: hit.length });
      },
    },
  });

  it('gives every empty plate of the batch a new key; activated plates and other batches keep theirs', async () => {
    const old = hashClaimKey(newClaimKey());
    const plates: P[] = [
      { code: 'AAAA', batchId: 'b1', activatedAt: null, claimKeyHash: old },
      { code: 'BBBB', batchId: 'b1', activatedAt: null, claimKeyHash: null },
      {
        code: 'CCCC',
        batchId: 'b1',
        activatedAt: new Date(),
        claimKeyHash: old,
      },
      { code: 'DDDD', batchId: 'b2', activatedAt: null, claimKeyHash: old },
    ];
    const keys = await rotateClaimKeys(fake(plates), 'b1');
    expect(Object.keys(keys).sort()).toEqual(['AAAA', 'BBBB']);
    for (const code of ['AAAA', 'BBBB']) {
      const p = plates.find((x) => x.code === code)!;
      expect(p.claimKeyHash).toBe(hashClaimKey(keys[code]));
      expect(claimKeyMatches(keys[code], p.claimKeyHash!)).toBe(true);
    }
    // The old key no longer works; activated and foreign plates untouched
    expect(plates[0].claimKeyHash).not.toBe(old);
    expect(plates[2].claimKeyHash).toBe(old);
    expect(plates[3].claimKeyHash).toBe(old);
  });

  it('leaves out a plate activated while rotating (guarded write)', async () => {
    const plates: P[] = [
      { code: 'AAAA', batchId: 'b1', activatedAt: null, claimKeyHash: null },
      { code: 'BBBB', batchId: 'b1', activatedAt: null, claimKeyHash: null },
    ];
    const keys = await rotateClaimKeys(fake(plates, 'BBBB'), 'b1');
    expect(Object.keys(keys)).toEqual(['AAAA']);
    expect(plates[1].claimKeyHash).toBeNull();
  });

  it('a batch with no empty plates rotates nothing', async () => {
    expect(await rotateClaimKeys(fake([]), 'b1')).toEqual({});
  });
});

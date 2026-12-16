import { PRUNE_BATCH, pruneOldHits, retentionCutoff } from './prune-hits';

function fakeDb(rows: number) {
  let left = rows;
  const calls: number[] = [];
  return {
    calls,
    count: jest.fn(() => Promise.resolve(left)),
    deleteBatch: jest.fn((_: Date, limit: number) => {
      const n = Math.min(left, limit);
      left -= n;
      calls.push(n);
      return Promise.resolve(n);
    }),
    left: () => left,
  };
}

describe('pruneOldHits (BE-18)', () => {
  const cutoff = new Date('2026-09-15T00:00:00Z');

  it('dry run only counts', async () => {
    const db = fakeDb(12_345);
    await expect(pruneOldHits(db, cutoff, true)).resolves.toEqual({
      deleted: 12_345,
      batches: 0,
    });
    expect(db.deleteBatch).not.toHaveBeenCalled();
    expect(db.left()).toBe(12_345);
  });

  it('deletes in batches of at most 5000 until none is left', async () => {
    const db = fakeDb(12_345);
    await expect(pruneOldHits(db, cutoff, false)).resolves.toEqual({
      deleted: 12_345,
      batches: 3,
    });
    expect(db.calls).toEqual([PRUNE_BATCH, PRUNE_BATCH, 2345]);
    expect(db.left()).toBe(0);
  });

  it('an exact multiple ends with one empty batch; nothing to delete = one call', async () => {
    const db = fakeDb(10_000);
    await pruneOldHits(db, cutoff, false);
    expect(db.calls).toEqual([5000, 5000, 0]);
    const empty = fakeDb(0);
    await expect(pruneOldHits(empty, cutoff, false)).resolves.toEqual({
      deleted: 0,
      batches: 1,
    });
  });

  it('stops at maxBatches (the rest goes on the next run)', async () => {
    const db = fakeDb(50_000);
    await expect(pruneOldHits(db, cutoff, false, 5000, 2)).resolves.toEqual({
      deleted: 10_000,
      batches: 2,
    });
  });

  it('cutoff is `days` before now', () => {
    expect(
      retentionCutoff(90, new Date('2026-12-14T00:00:00Z')).toISOString(),
    ).toBe('2026-09-15T00:00:00.000Z');
  });
});

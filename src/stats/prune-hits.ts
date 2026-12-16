/** Rows deleted per statement: short transactions, no long lock on "Hit". */
export const PRUNE_BATCH = 5000;

export type HitPruneDb = {
  /** How many hits are older than `cutoff` */
  count(cutoff: Date): Promise<number>;
  /** Deletes at most `limit` hits older than `cutoff`; returns how many went */
  deleteBatch(cutoff: Date, limit: number): Promise<number>;
};

/**
 * Deletes accesses older than `cutoff` in batches of at most PRUNE_BATCH rows, until none is left.
 * `dryRun`: only counts. `maxBatches` bounds one call (the rest goes on the next run).
 */
export async function pruneOldHits(
  db: HitPruneDb,
  cutoff: Date,
  dryRun: boolean,
  batchSize = PRUNE_BATCH,
  maxBatches = 2000,
) {
  if (dryRun) return { deleted: await db.count(cutoff), batches: 0 };
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const n = await db.deleteBatch(cutoff, batchSize);
    batches++;
    deleted += n;
    if (n < batchSize) break;
  }
  return { deleted, batches };
}

/** Start of the retention window: `days` before `now`. */
export const retentionCutoff = (days: number, now = new Date()) =>
  new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

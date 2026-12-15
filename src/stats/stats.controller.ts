import { Controller, HttpCode, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Roles, type AuthUser } from '../common/auth';
import { RequestIp } from '../common/throttler';
import { ZodPipe } from '../common/zod';
import { env } from '../env';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';
import { pruneOldHits, retentionCutoff } from './prune-hits';

const pruneQuery = z.object({
  days: z.coerce.number().int().min(7).max(3650).optional(),
  dryRun: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
});

/** Access statistics maintenance (admins). */
@Controller('stats')
@Roles('ADMIN')
export class StatsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Deletes plate scans / page visits older than the retention (HIT_RETENTION_DAYS, or `?days=`, at least 7). */
  @Post('prune-hits')
  @HttpCode(200)
  async pruneHits(
    @CurrentUser() me: AuthUser,
    @Query(new ZodPipe(pruneQuery)) q: z.output<typeof pruneQuery>,
    @RequestIp() ip: string | null,
  ) {
    const retentionDays = q.days ?? env.HIT_RETENTION_DAYS;
    const cutoff = retentionCutoff(retentionDays);
    const { deleted } = await pruneOldHits(
      {
        count: (c) =>
          this.prisma.hit.count({ where: { createdAt: { lt: c } } }),
        // Prisma's deleteMany has no LIMIT: one bounded statement per batch
        deleteBatch: (c, limit) =>
          this.prisma.$executeRaw(
            Prisma.sql`DELETE FROM "Hit" WHERE "id" IN (SELECT "id" FROM "Hit" WHERE "createdAt" < ${c} LIMIT ${limit})`,
          ),
      },
      cutoff,
      q.dryRun,
    );
    const result = { dryRun: q.dryRun, retentionDays, cutoff, deleted };
    await this.audit.record({
      action: 'HITS_PRUNE',
      actor: me,
      ip,
      meta: result,
    });
    return result;
  }
}

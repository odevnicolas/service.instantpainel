import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles } from '../common/auth';
import { ZodPipe } from '../common/zod';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';

const auditQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(50),
  action: z.string().trim().max(64).optional(),
  actorId: z.uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

/** Security audit trail (admins only), newest first. */
@Controller('audit-logs')
@Roles('ADMIN')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query(new ZodPipe(auditQuery)) q: z.output<typeof auditQuery>) {
    const where: Prisma.AuditLogWhereInput = {
      ...(q.action && { action: q.action }),
      ...(q.actorId && { actorId: q.actorId }),
      ...((q.from || q.to) && { createdAt: { gte: q.from, lte: q.to } }),
    };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
        select: {
          id: true,
          action: true,
          targetType: true,
          targetId: true,
          ip: true,
          meta: true,
          createdAt: true,
          actor: { select: { id: true, name: true, email: true } },
          impersonator: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total };
  }
}

import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';

/** Keys whose values never go into an audit entry (any depth, any case). */
const SECRET_KEY =
  /pass(word)?|token|secret|hash|key|authorization|cookie|session|jwt|claim/i;
const MAX_DEPTH = 4;
const MAX_STRING = 500;
const MAX_ITEMS = 50;

/**
 * Copy of `meta` safe to store: secret-looking keys dropped, strings cut to 500 chars, arrays/objects capped,
 * nesting limited. Only plain JSON values survive.
 */
export function sanitizeMeta(
  value: unknown,
  depth = 0,
): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, MAX_STRING);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(value))
    return value.slice(0, MAX_ITEMS).map((v) => sanitizeMeta(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [k, v] of Object.entries(value).slice(0, MAX_ITEMS))
      if (!SECRET_KEY.test(k)) out[k] = sanitizeMeta(v, depth + 1);
    return out;
  }
  return null;
}

export type AuditEntry = {
  action: string;
  /** Who did it: the logged user (its impersonatorId, if any, is recorded too) */
  actor?: { id: string; impersonatorId?: string } | null;
  targetType?: string;
  targetId?: string | null;
  ip?: string | null;
  meta?: Record<string, unknown>;
};

/**
 * Security audit trail (AuditLog). Fail-safe: a failed write is logged and swallowed, never failing the business
 * request it describes.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      const meta = entry.meta ? sanitizeMeta(entry.meta) : null;
      await this.prisma.auditLog.create({
        data: {
          action: entry.action.slice(0, 64),
          actorId: entry.actor?.id ?? null,
          impersonatorId: entry.actor?.impersonatorId ?? null,
          targetType: entry.targetType?.slice(0, 64) ?? null,
          targetId: entry.targetId?.slice(0, 128) ?? null,
          ip: entry.ip?.slice(0, 64) ?? null,
          ...(meta !== null && { meta }),
        },
      });
    } catch (e) {
      this.logger.warn(
        `audit write failed (${entry.action}): ${(e as Error).name}`,
      );
    }
  }
}

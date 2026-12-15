import {
  BadRequestException,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Roles, type AuthUser } from '../common/auth';
import { RequestIp } from '../common/throttler';
import { ZodPipe } from '../common/zod';
import { env } from '../env';
import { PrismaService } from '../prisma.service';
import {
  MIME_BY_EXT,
  UPLOAD_NAME_RE,
  findOrphans,
  quotaRefusal,
  referencedUploads,
} from './orphans';
import { hasActiveSvgContent, sniff } from './sniff';

const MAX_MB = 10;

const flag = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');
const deleteQuery = z.object({ force: flag });
const cleanupQuery = z.object({
  dryRun: flag,
  graceHours: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .optional(),
});

/** File on disk, ignoring one that is already gone. */
const removeFile = (name: string) =>
  unlink(join(env.UPLOAD_DIR, name)).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });

/**
 * Logo, background, PDF and block images. Returns the public URL to put in the page config.
 * Every file is recorded (Upload: owner, size) for per-user quotas and orphan cleanup.
 * ponytail: local disk (UPLOAD_DIR); move to object storage (S3, Vercel Blob…) before running more than one instance
 * (and keep the CSP/nosniff headers of app.setup.ts there: SVGs rely on them).
 * Throttling stays at the global default: "Enviar para produção" uploads one file per plate (up to 500 in a row).
 */
@Controller('uploads')
export class UploadsController {
  private readonly logger = new Logger(UploadsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      // One file field; nothing else in the form
      limits: {
        fileSize: MAX_MB * 1024 * 1024,
        files: 1,
        fields: 5,
        parts: 6,
        fieldSize: 1024,
      },
    }),
  )
  async upload(
    @CurrentUser() me: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file)
      throw new BadRequestException(
        `Envie um arquivo no campo "file" (até ${MAX_MB} MB).`,
      );
    const ext = sniff(file.buffer);
    if (!ext)
      throw new BadRequestException(
        'Formato não suportado. Use PNG, JPG, WEBP, GIF, SVG ou PDF.',
      );
    if (ext === 'svg' && hasActiveSvgContent(file.buffer))
      throw new BadRequestException(
        'Este SVG tem scripts ou eventos e não é aceito. Exporte-o de novo sem scripts (ou envie PNG).',
      );
    // Admins and production staff ("Enviar para produção": one file per plate) have no quota
    if (me.role !== 'ADMIN' && !me.erpRole) {
      const usage = await this.prisma.upload.aggregate({
        where: { ownerId: me.id },
        _count: { _all: true },
        _sum: { sizeBytes: true },
      });
      const refusal = quotaRefusal(
        { files: usage._count._all, bytes: usage._sum.sizeBytes ?? 0 },
        file.size,
        { files: env.UPLOAD_QUOTA_FILES, bytes: env.UPLOAD_QUOTA_BYTES },
      );
      if (refusal) throw new PayloadTooLargeException(refusal);
    }

    const name = `${randomUUID()}.${ext}`;
    await mkdir(env.UPLOAD_DIR, { recursive: true });
    await writeFile(join(env.UPLOAD_DIR, name), file.buffer);
    try {
      await this.prisma.upload.create({
        data: {
          filename: name,
          mime: MIME_BY_EXT[ext],
          sizeBytes: file.size,
          ownerId: me.id,
        },
      });
    } catch (e) {
      // No record, no file: an unrecorded file would escape quotas and cleanup
      await removeFile(name).catch(() => undefined);
      throw e;
    }
    return { url: `${env.PUBLIC_URL}/uploads/${name}` };
  }

  /**
   * Admins: deletes uploads nobody references (pages, menus, batch art, orders) and older than the grace period.
   * `?dryRun=true` only reports. Files uploaded before uploads were recorded are never touched.
   */
  @Post('cleanup')
  @Roles('ADMIN')
  @HttpCode(200)
  async cleanup(
    @CurrentUser() me: AuthUser,
    @Query(new ZodPipe(cleanupQuery)) q: z.output<typeof cleanupQuery>,
    @RequestIp() ip: string | null,
  ) {
    const graceHours = q.graceHours ?? env.UPLOAD_ORPHAN_GRACE_HOURS;
    const cutoff = new Date(Date.now() - graceHours * 60 * 60 * 1000);
    const [uploads, referenced] = await Promise.all([
      this.prisma.upload.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true, filename: true, sizeBytes: true, createdAt: true },
      }),
      this.references(),
    ]);
    const orphans = findOrphans(uploads, referenced, cutoff);
    let deleted = 0;
    let bytesFreed = 0;
    if (!q.dryRun)
      for (const o of orphans) {
        try {
          await removeFile(o.filename);
          await this.prisma.upload.delete({ where: { id: o.id } });
          deleted++;
          bytesFreed += o.sizeBytes;
        } catch (e) {
          this.logger.warn(
            `cleanup: ${o.filename} skipped (${(e as Error).name})`,
          );
        }
      }
    const result = {
      dryRun: q.dryRun,
      graceHours,
      scanned: uploads.length,
      orphans: orphans.length,
      deleted,
      bytesFreed,
    };
    await this.audit.record({
      action: 'UPLOAD_CLEANUP',
      actor: me,
      ip,
      meta: result,
    });
    return result;
  }

  /** Deletes one of your uploads (admins: anyone's). Refused while a page, menu, batch or order still uses it. */
  @Delete(':name')
  @HttpCode(204)
  async remove(
    @CurrentUser() me: AuthUser,
    @Param('name') name: string,
    @Query(new ZodPipe(deleteQuery)) q: z.output<typeof deleteQuery>,
    @RequestIp() ip: string | null,
  ) {
    if (!UPLOAD_NAME_RE.test(name))
      throw new BadRequestException('Nome de arquivo inválido.');
    const admin = me.role === 'ADMIN';
    const upload = await this.prisma.upload.findUnique({
      where: { filename: name },
    });
    // Files from before uploads were recorded have no owner: only admins may remove them
    if (!upload && !admin)
      throw new NotFoundException('Arquivo não encontrado.');
    if (upload && upload.ownerId !== me.id && !admin)
      throw new ForbiddenException('Você só pode excluir arquivos que enviou.');
    if (!(admin && q.force) && (await this.references()).has(name))
      throw new ConflictException(
        'Este arquivo ainda é usado em uma página, cardápio, lote ou pedido.',
      );
    await removeFile(name);
    if (upload) await this.prisma.upload.delete({ where: { id: upload.id } });
    await this.audit.record({
      action: 'UPLOAD_DELETE',
      actor: me,
      targetType: 'Upload',
      targetId: name,
      ip,
      meta: { forced: admin && q.force, ownerId: upload?.ownerId ?? null },
    });
  }

  /** Every upload name referenced by pages, menus, batch art and production orders. */
  private async references() {
    const [pages, menus, batches, orders] = await Promise.all([
      this.prisma.page.findMany({ select: { content: true } }),
      this.prisma.menu.findMany({ select: { content: true } }),
      this.prisma.plateBatch.findMany({
        where: { art: { not: null } },
        select: { art: true },
      }),
      this.prisma.order.findMany({ select: { files: true } }),
    ]);
    return referencedUploads({ pages, menus, batches, orders });
  }
}

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { z } from 'zod';
import { AuthService, hashPassword } from '../auth/auth.service';
import { CurrentUser, Roles, type AuthUser } from '../common/auth';
import { PerUser, RequestIp } from '../common/throttler';
import { AuditService } from '../audit/audit.service';
import type { Response } from 'express';
import { LINK_REQUESTED, LinkRequestsService } from './link-requests.service';
import { ZodPipe, email, listQuery, paginate, password } from '../common/zod';
import { Prisma } from '../generated/prisma/client';
import { env } from '../env';
import { PrismaService } from '../prisma.service';

const name = z.string().trim().min(1).max(100);
const role = z.enum(['CLIENT', 'RESELLER']); // admins are created by the seed only
/** Job in production (ERP); null = none. Only admins set it. */
const erpRole = z.enum(['ORDERS', 'CUTTING', 'PRINTING']).nullable();
const listBody = listQuery.extend({ role: role.optional() });
const createBody = z.object({
  name,
  email,
  password,
  role: role.default('CLIENT'),
  erpRole: erpRole.default(null),
});
const linkBody = z.object({ email });
const updateBody = z.object({
  name: name.optional(),
  role: role.optional(),
  erpRole: erpRole.optional(),
  password: password.optional(),
});

const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  erpRole: true,
  status: true,
  _count: { select: { pages: true } },
} as const;
/** Which security-relevant fields a PATCH /users/:id really changes (password, role, erpRole). */
export function securityChanges(
  current: { role: string; erpRole: string | null },
  body: { password?: string; role?: string; erpRole?: string | null },
) {
  const changed: string[] = [];
  if (body.password) changed.push('password');
  if (body.role !== undefined && body.role !== current.role)
    changed.push('role');
  if (body.erpRole !== undefined && body.erpRole !== current.erpRole)
    changed.push('erpRole');
  return changed;
}

const view = ({
  _count,
  ...u
}: Prisma.UserGetPayload<{ select: typeof userSelect }>) => ({
  ...u,
  pages: _count.pages,
});

/** "Usuários" screen: an admin manages everyone, a reseller manages its clients. */
@Controller('users')
@Roles('ADMIN', 'RESELLER')
export class UsersController {
  private readonly logger = new Logger(UsersController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly linkRequests: LinkRequestsService,
  ) {}

  @Get()
  async list(
    @CurrentUser() me: AuthUser,
    @Query(new ZodPipe(listBody)) q: z.output<typeof listBody>,
  ) {
    const where: Prisma.UserWhereInput = {
      ...(me.role === 'ADMIN' ? { id: { not: me.id } } : { managerId: me.id }),
      ...(q.role && { role: q.role }),
      ...(q.search && {
        OR: [
          { name: { contains: q.search, mode: 'insensitive' } },
          { email: { contains: q.search, mode: 'insensitive' } },
        ],
      }),
    };
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: userSelect,
        orderBy: { name: 'asc' },
        ...paginate(q),
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items: items.map(view), total };
  }

  @Post()
  async create(
    @CurrentUser() me: AuthUser,
    @Body(new ZodPipe(createBody)) body: z.output<typeof createBody>,
  ) {
    if (me.role !== 'ADMIN' && (body.role !== 'CLIENT' || body.erpRole))
      throw new ForbiddenException('Revendedores só podem criar clientes.');
    try {
      const user = await this.prisma.user.create({
        data: {
          name: body.name,
          email: body.email,
          role: body.role,
          erpRole: body.erpRole,
          passwordHash: await hashPassword(body.password),
          managerId: me.id,
        },
        select: userSelect,
      });
      return view(user);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        throw new ConflictException(
          'Já existe um usuário com este e-mail. Use "Relacionar usuário existente".',
        );
      throw e;
    }
  }

  /**
   * "Relacionar usuário existente". Admins link a free (or another manager's) user directly. Resellers only ask:
   * a pending request the user approves in "Minha conta" (see LinkRequestsService), answered 202 with the same
   * neutral message whatever the e-mail is, so it tells nothing about who is registered.
   */
  @Post('link')
  @PerUser(20) // each try costs a reseller a request: no bulk probing
  async link(
    @CurrentUser() me: AuthUser,
    @Body(new ZodPipe(linkBody)) body: z.output<typeof linkBody>,
    @Res({ passthrough: true }) res: Response,
    @RequestIp() ip: string | null,
  ) {
    if (me.role !== 'ADMIN') {
      if (!env.RESELLER_LINK_ENABLED)
        throw new ForbiddenException(
          'Só administradores podem relacionar usuários existentes.',
        );
      const targetId = await this.linkRequests.request(me, body.email);
      if (targetId)
        await this.audit.record({
          action: 'USER_LINK_REQUEST',
          actor: me,
          targetType: 'User',
          targetId,
          ip,
        });
      else this.logger.warn(`link request not eligible: reseller=${me.id}`);
      res.status(HttpStatus.ACCEPTED);
      return LINK_REQUESTED;
    }

    const user = await this.prisma.user.findUnique({
      where: { email: body.email },
    });
    if (!user) throw new NotFoundException('Nenhum usuário com este e-mail.');
    if (user.managerId === me.id)
      throw new ConflictException('Este usuário já está relacionado a você.');
    if (user.id === me.id || user.role === 'ADMIN')
      throw new BadRequestException('Este usuário não pode ser relacionado.');
    // Guarded on the manager it had: two admins linking the same user at once can't both win
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, managerId: user.managerId },
      data: { managerId: me.id },
    });
    if (!count)
      throw new ConflictException(
        'Este usuário acabou de mudar. Tente de novo.',
      );
    await this.audit.record({
      action: 'USER_LINK_DIRECT',
      actor: me,
      targetType: 'User',
      targetId: user.id,
      ip,
      meta: { previousManagerId: user.managerId },
    });
    return {
      ...view(
        await this.prisma.user.findUniqueOrThrow({
          where: { id: user.id },
          select: userSelect,
        }),
      ),
      linked: true,
    };
  }

  /** Link requests this admin/reseller sent that still wait for the user's answer. */
  @Get('link-requests')
  outgoingLinkRequests(@CurrentUser() me: AuthUser) {
    return this.linkRequests.outgoing(me);
  }

  /** Withdraws a pending link request. */
  @Delete('link-requests/:id')
  async cancelLinkRequest(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @RequestIp() ip: string | null,
  ) {
    await this.linkRequests.cancel(me, id);
    await this.audit.record({
      action: 'USER_LINK_CANCEL',
      actor: me,
      targetType: 'LinkRequest',
      targetId: id,
      ip,
    });
    return { ok: true };
  }

  @Patch(':id')
  async update(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateBody)) body: z.output<typeof updateBody>,
    @RequestIp() ip: string | null,
  ) {
    const current = await this.managed(me, id);
    if ((body.role || body.erpRole !== undefined) && me.role !== 'ADMIN')
      throw new ForbiddenException(
        'Só administradores mudam o nível de um usuário.',
      );
    const data: Prisma.UserUpdateInput = {
      name: body.name,
      role: body.role,
      erpRole: body.erpRole,
    };
    if (body.password) data.passwordHash = await hashPassword(body.password);
    // New password or new powers: the user's open sessions end (they log in again with what changed)
    const changed = securityChanges(current, body);
    if (changed.length) {
      data.sessionVersion = { increment: 1 };
      await this.audit.record({
        action: 'USER_SECURITY_UPDATE',
        actor: me,
        targetType: 'User',
        targetId: id,
        ip,
        meta: { changed },
      });
    }
    return view(
      await this.prisma.user.update({
        where: { id },
        data,
        select: userSelect,
      }),
    );
  }

  @Post(':id/suspend')
  async suspend(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @RequestIp() ip: string | null,
  ) {
    await this.managed(me, id);
    // sessionVersion too: reactivating later doesn't bring old tokens back
    const user = await this.prisma.user.update({
      where: { id },
      data: { status: 'SUSPENDED', sessionVersion: { increment: 1 } },
      select: userSelect,
    });
    await this.audit.record({
      action: 'USER_SUSPEND',
      actor: me,
      targetType: 'User',
      targetId: id,
      ip,
    });
    return view(user);
  }

  @Post(':id/activate')
  async activate(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.managed(me, id);
    return view(
      await this.prisma.user.update({
        where: { id },
        data: { status: 'ACTIVE' },
        select: userSelect,
      }),
    );
  }

  /**
   * Deletes the user and the pages it owns; its plates stay, without owner.
   * A reseller's clients move to whoever deletes it: left without a manager, any reseller could "relacionar" them.
   */
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @RequestIp() ip: string | null,
  ) {
    await this.managed(me, id);
    await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { managerId: id },
        data: { managerId: me.id },
      }),
      this.prisma.user.delete({ where: { id } }),
    ]);
    await this.audit.record({
      action: 'USER_DELETE',
      actor: me,
      targetType: 'User',
      targetId: id,
      ip,
    });
  }

  /** "Logar como": a short session as the managed user (token carries who started it). */
  @Post(':id/impersonate')
  async impersonate(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @RequestIp() ip: string | null,
  ) {
    const user = await this.managed(me, id);
    if (user.status !== 'ACTIVE')
      throw new BadRequestException('Este usuário está suspenso.');
    // The token carries who started it (admin → reseller → client keeps the admin) and both session versions
    const originId = me.impersonatorId ?? me.id;
    const origin = me.impersonatorId
      ? await this.prisma.user.findUniqueOrThrow({
          where: { id: originId },
          select: { sessionVersion: true },
        })
      : me;
    await this.audit.record({
      action: 'USER_IMPERSONATE',
      actor: me,
      targetType: 'User',
      targetId: user.id,
      ip,
    });
    return this.auth.token(
      {
        sub: user.id,
        sv: user.sessionVersion,
        imp: originId,
        asv: origin.sessionVersion,
      },
      2 * 60 * 60,
    );
  }

  /** The target user, if `me` manages it (admins manage everyone but themselves). */
  private async managed(me: AuthUser, id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (
      !user ||
      user.id === me.id ||
      (me.role !== 'ADMIN' && user.managerId !== me.id)
    )
      throw new NotFoundException('Usuário não encontrado.');
    if (user.role === 'ADMIN')
      throw new ForbiddenException(
        'Administradores não podem ser alterados por aqui.',
      );
    return user;
  }
}

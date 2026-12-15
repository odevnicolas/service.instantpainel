import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Patch,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { compare } from 'bcryptjs';
import { z } from 'zod';
import { CurrentUser, Public, type AuthUser } from '../common/auth';
import { ClientKey, PerUser, RequestIp } from '../common/throttler';
import { AuditService } from '../audit/audit.service';
import { ZodPipe, email, password } from '../common/zod';
import { PrismaService } from '../prisma.service';
import { AuthService, hashPassword } from './auth.service';

const loginBody = z.object({
  email,
  password: z.string().min(1).max(200),
  remember: z.boolean().default(false),
});
const nameBody = z.object({ name: z.string().trim().min(1).max(100) });
const passwordBody = z.object({
  current: z.string().min(1).max(200),
  next: password,
});

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // Brute-force brake: 5 attempts per minute per client, plus the per-account lockout in AuthService
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  login(
    @Body(new ZodPipe(loginBody)) body: z.output<typeof loginBody>,
    @ClientKey() client: string,
  ) {
    return this.auth.login(body.email, body.password, body.remember, client);
  }

  /** Logged user ("Minha conta", sidebar). `impersonating` is set while an admin/reseller uses "Logar como". */
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    const { impersonatorId, sessionVersion: _, tokenExp: __, ...rest } = user;
    return { ...rest, impersonating: Boolean(impersonatorId) };
  }

  /** "Encerrar todas as sessões": every token of this user stops working (this one included). */
  @Post('auth/logout-all')
  @PerUser(5)
  @HttpCode(200)
  async logoutAll(
    @CurrentUser() user: AuthUser,
    @RequestIp() ip: string | null,
  ) {
    // "Logar como" acts for the user: it doesn't get to end the user's own devices
    if (user.impersonatorId)
      throw new ForbiddenException(
        'Saia do "Logar como" para encerrar as sessões deste usuário.',
      );
    const { sessionVersion } = await this.prisma.user.update({
      where: { id: user.id },
      data: { sessionVersion: { increment: 1 } },
      select: { sessionVersion: true },
    });
    await this.audit.record({
      action: 'AUTH_LOGOUT_ALL',
      actor: user,
      targetType: 'User',
      targetId: user.id,
      ip,
    });
    return { ok: true, sessionVersion };
  }

  @Patch('me')
  async rename(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(nameBody)) body: z.output<typeof nameBody>,
  ) {
    const {
      id,
      email: mail,
      name,
      role,
    } = await this.prisma.user.update({
      where: { id: user.id },
      data: { name: body.name },
    });
    return { id, email: mail, name, role };
  }

  // The current password is checked here: a tight limit keeps a stolen session from guessing it
  // Every other session ends (sessionVersion + 1); the caller gets a fresh token to stay logged in.
  @PerUser(5)
  @Post('me/password')
  @HttpCode(200)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(passwordBody)) body: z.output<typeof passwordBody>,
    @RequestIp() ip: string | null,
  ) {
    // "Logar como" acts for the user, it doesn't own their password
    if (user.impersonatorId)
      throw new ForbiddenException(
        'Saia do "Logar como" para trocar a senha deste usuário.',
      );
    const { passwordHash } = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { passwordHash: true },
    });
    if (!(await compare(body.current, passwordHash)))
      throw new BadRequestException('A senha atual está incorreta.');
    const { sessionVersion } = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(body.next),
        sessionVersion: { increment: 1 },
      },
      select: { sessionVersion: true },
    });
    await this.audit.record({
      action: 'AUTH_PASSWORD_CHANGE',
      actor: user,
      targetType: 'User',
      targetId: user.id,
      ip,
    });
    // expiresIn: what's left of this session (the BFF keeps a "Lembrar login" cookie persistent with it)
    const { token, expiresIn } = await this.auth.reissue({
      ...user,
      sessionVersion,
    });
    return { ok: true, token, expiresIn };
  }
}

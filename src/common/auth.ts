import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ErpRole, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';

const IS_PUBLIC = 'isPublic';
const ROLES = 'roles';

/** Route without login (public plate redirect, public page, login). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Only these roles may call the route. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

export const authUserSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  status: true,
  managerId: true,
  erpRole: true,
  sessionVersion: true,
} as const;
export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  managerId: string | null;
  erpRole: ErpRole | null;
  impersonatorId?: string;
  /** User.sessionVersion the request was authenticated with (new tokens are signed with it) */
  sessionVersion: number;
  /** Expiry of the presented token (seconds since epoch), to reissue one with the same lifetime */
  tokenExp?: number;
};
/**
 * `sv`: the user's sessionVersion when the token was issued; `imp`: who started a "Logar como", `asv` their
 * sessionVersion. Tokens issued before sessions were versioned carry neither: they count as version 0.
 */
export type TokenPayload = {
  sub: string;
  imp?: string;
  sv?: number;
  asv?: number;
  exp?: number;
};

/** The version a token claims (legacy tokens without it = 0). */
export const tokenVersion = (v: unknown) => (typeof v === 'number' ? v : 0);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<{ user: AuthUser }>().user,
);

/** Global guard: every route needs `Authorization: Bearer <token>` unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets))
      return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token) throw new UnauthorizedException('Faça login para continuar.');

    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(token);
    } catch {
      throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    }

    // Read on every request so suspending or deleting a user takes effect immediately
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: authUserSelect,
    });
    // sessionVersion bumped (password change, "sair de todos", suspension): every older token is dead
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      tokenVersion(payload.sv) !== user.sessionVersion
    )
      throw new UnauthorizedException(
        'Sua sessão não é mais válida. Entre novamente.',
      );
    // "Logar como": whoever started it must still be allowed to (active, admin/reseller, still managing the user)
    // and still be on the same session version
    if (
      payload.imp &&
      !(await this.impersonationValid(payload.imp, payload.asv, user))
    )
      throw new UnauthorizedException(
        'Sua sessão não é mais válida. Entre novamente.',
      );
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      managerId: user.managerId,
      erpRole: user.erpRole,
      impersonatorId: payload.imp,
      sessionVersion: user.sessionVersion,
      tokenExp: payload.exp,
    };

    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES,
      targets,
    );
    if (roles && !roles.includes(user.role))
      throw new ForbiddenException('Você não tem permissão para isso.');
    return true;
  }

  private async impersonationValid(
    impersonatorId: string,
    asv: unknown,
    target: { managerId: string | null },
  ) {
    const imp = await this.prisma.user.findUnique({
      where: { id: impersonatorId },
      select: { role: true, status: true, sessionVersion: true },
    });
    return (
      impersonationAllowed(imp, impersonatorId, target) &&
      tokenVersion(asv) === imp?.sessionVersion
    );
  }
}

/** Whether an impersonation token is still honoured. Admins may impersonate anyone; resellers only users they manage. */
export function impersonationAllowed(
  impersonator: { role: Role; status: string } | null,
  impersonatorId: string,
  target: { managerId: string | null },
) {
  if (!impersonator || impersonator.status !== 'ACTIVE') return false;
  if (impersonator.role === 'ADMIN') return true;
  // Chained "Logar como" (admin → reseller → client) keeps the admin as `imp`, handled above
  return (
    impersonator.role === 'RESELLER' && target.managerId === impersonatorId
  );
}

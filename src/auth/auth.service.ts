import {
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, getRounds, hash } from 'bcryptjs';
import type { TokenPayload } from '../common/auth';
import { PrismaService } from '../prisma.service';
import { LoginLimiter } from './login-limiter';

/** bcrypt work factor for new hashes; older (cost 10) hashes are upgraded on the next successful login. */
export const BCRYPT_COST = 12;

// Compared against when the e-mail doesn't exist, so response time doesn't reveal which e-mails are registered
const DUMMY_HASH = hash('not-a-real-password', BCRYPT_COST);

export const hashPassword = (password: string) => hash(password, BCRYPT_COST);

const DAY = 24 * 60 * 60;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly limiter: LoginLimiter,
  ) {}

  /** `client`: who is calling (see clientTracker), for the per-account lockout. */
  async login(
    email: string,
    password: string,
    remember: boolean,
    client = 'unknown',
  ) {
    this.limiter.check(email, client);
    const user = await this.prisma.user.findUnique({ where: { email } });
    const ok = await compare(
      password,
      user?.passwordHash ?? (await DUMMY_HASH),
    );
    if (!user || !ok) {
      this.limiter.fail(email, client);
      throw new UnauthorizedException('E-mail ou senha incorretos.');
    }
    this.limiter.succeed(email, client);
    if (user.status !== 'ACTIVE')
      throw new ForbiddenException(
        'Sua conta está suspensa. Fale com quem gerencia o seu acesso.',
      );
    await this.upgradeHash(user.id, user.passwordHash, password);

    // "Lembrar login": 30 days; otherwise a work-day session
    const expiresIn = remember ? 30 * DAY : DAY / 2;
    return {
      ...(await this.token(
        { sub: user.id, sv: user.sessionVersion },
        expiresIn,
      )),
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    };
  }

  /** Token for a session that changed version (password change): same remaining lifetime, at least a minute. */
  reissue(
    user: { id: string; sessionVersion: number; tokenExp?: number },
    nowSeconds = Math.floor(Date.now() / 1000),
  ) {
    const remaining = user.tokenExp ? user.tokenExp - nowSeconds : DAY / 2;
    return this.token(
      { sub: user.id, sv: user.sessionVersion },
      Math.max(60, Math.min(remaining, 30 * DAY)),
    );
  }

  async token(payload: Omit<TokenPayload, 'exp'>, expiresIn: number) {
    return {
      token: await this.jwt.signAsync(payload, { expiresIn }),
      expiresIn,
    };
  }

  /** Re-hashes a weaker (older) hash with the current cost, now that the plain password is known. Never fails the login. */
  private async upgradeHash(id: string, current: string, password: string) {
    try {
      if (getRounds(current) >= BCRYPT_COST) return;
      await this.prisma.user.updateMany({
        where: { id, passwordHash: current }, // a password changed meanwhile is left alone
        data: { passwordHash: await hashPassword(password) },
      });
    } catch (e) {
      this.logger.warn(`Password rehash skipped: ${(e as Error).name}`);
    }
  }
}

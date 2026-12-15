import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditController } from './audit/audit.controller';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { LoginLimiter } from './auth/login-limiter';
import { CashController } from './cash/cash.controller';
import { AuthGuard } from './common/auth';
import { PrismaExceptionFilter } from './common/prisma-exception.filter';
import { Scope } from './common/scope';
import { ClientThrottlerGuard, DEFAULT_LIMIT } from './common/throttler';
import { env } from './env';
import { MenusController } from './menus/menus.controller';
import { PlateRelease } from './menus/plate-release';
import { OrdersController } from './orders/orders.controller';
import { PagesController } from './pages/pages.controller';
import { PlatesController } from './plates/plates.controller';
import { PrismaService } from './prisma.service';
import { PublicController } from './public/public.controller';
import { StatsController } from './stats/stats.controller';
import { StatsService } from './stats/stats.service';
import { UploadsController } from './uploads/uploads.controller';
import { LinkRequestsService } from './users/link-requests.service';
import { MeLinkRequestsController } from './users/me-link-requests.controller';
import { UsersController } from './users/users.controller';

// One module: the API is small; split into feature modules when a part grows its own dependencies.
@Module({
  imports: [
    // HS256 pinned on both sides (tokens never carried another algorithm). No iss/aud yet: existing tokens lack them
    JwtModule.register({
      global: true,
      secret: env.JWT_SECRET,
      signOptions: { algorithm: 'HS256' },
      verifyOptions: { algorithms: ['HS256'] },
    }),
    // Default limit per client; login and other sensitive routes have stricter ones (see common/throttler.ts)
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: DEFAULT_LIMIT }],
      errorMessage:
        'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.',
    }),
  ],
  controllers: [
    AuthController,
    UsersController,
    PagesController,
    PlatesController,
    PublicController,
    UploadsController,
    OrdersController,
    CashController,
    MenusController,
    MeLinkRequestsController,
    AuditController,
    StatsController,
  ],
  providers: [
    PrismaService,
    Scope,
    AuthService,
    LoginLimiter,
    StatsService,
    PlateRelease,
    AuditService,
    LinkRequestsService,
    { provide: APP_GUARD, useClass: ClientThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: PrismaExceptionFilter },
  ],
})
export class AppModule {}

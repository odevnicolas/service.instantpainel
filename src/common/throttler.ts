import {
  createParamDecorator,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { env } from '../env';
import { clientTracker, trustedClientIp, userTracker } from './client-ip';

type TrackedRequest = Parameters<typeof clientTracker>[0];
const MINUTE = 60_000;
/** The module-wide default (app.module.ts). */
export const DEFAULT_LIMIT = 300;

/** Global throttler keyed by the real client (see clientTracker), not the BFF's egress IP. */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    return Promise.resolve(
      clientTracker(req as TrackedRequest, env.INTERNAL_PROXY_KEY),
    );
  }
}

/** `@ClientKey()`: the same client identity the throttler uses (login lockout). */
export const ClientKey = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    clientTracker(
      ctx.switchToHttp().getRequest<TrackedRequest>(),
      env.INTERNAL_PROXY_KEY,
    ),
);

/** `@TrustedClientIp()`: the client IP vouched for by a BFF, or undefined (see trustedClientIp). */
export const TrustedClientIp = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    trustedClientIp(
      ctx.switchToHttp().getRequest<TrackedRequest>(),
      env.INTERNAL_PROXY_KEY,
    ),
);

/** `limit` calls per minute per logged-in user (verified token; safe before INTERNAL_PROXY_KEY: users are told apart by token). */
export const PerUser = (limit: number) =>
  Throttle({
    default: {
      limit,
      ttl: MINUTE,
      getTracker: (req) =>
        userTracker(
          req as TrackedRequest,
          env.INTERNAL_PROXY_KEY,
          env.JWT_SECRET,
        ),
    },
  });

/**
 * `limit` calls per minute per client on public routes, for requests whose client is known (a BFF with
 * INTERNAL_PROXY_KEY sent X-Client-IP). Any other request keeps the default limit: before the key is set (or from a
 * BFF server render that doesn't forward the IP) every call shares one IP, and a tight limit would hit all customers.
 */
export const PerClient = (limit: number) =>
  Throttle({
    default: {
      limit: (ctx: ExecutionContext) =>
        trustedClientIp(
          ctx.switchToHttp().getRequest<TrackedRequest>(),
          env.INTERNAL_PROXY_KEY,
        )
          ? limit
          : DEFAULT_LIMIT,
      ttl: MINUTE,
    },
  });

/** `@RequestIp()`: the client IP for audit entries (vouched by a BFF, else the proxy-resolved `req.ip`). */
export const RequestIp = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<TrackedRequest>();
    return trustedClientIp(req, env.INTERNAL_PROXY_KEY) ?? req.ip ?? null;
  },
);

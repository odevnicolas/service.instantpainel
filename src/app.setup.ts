import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { env } from './env';

/** Browser origins of the three frontends. `LINKS_URL` may carry a path (`…/l`): only its origin matters to CORS. */
export const corsOrigins = (urls: string[]) => [
  ...new Set(urls.map((u) => new URL(u).origin)),
];

/** HTTP setup shared by main.ts and the e2e tests. */
export function setupApp(app: NestExpressApplication) {
  app.disable('x-powered-by');
  // JSON API: no CSP here (the /uploads headers below keep theirs); images are shown cross-origin by the frontends
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' }, // browsers' default: plate redirects keep it
    }),
  );
  // The frontends call the API from their servers (BFF); CORS only matters for direct browser calls, without cookies
  app.enableCors({
    origin: corsOrigins([env.APP_URL, env.LINKS_URL, env.MENU_URL]),
    credentials: false,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type', 'if-match'],
  });
  // Page configs with many blocks; files go through /uploads. No compressed bodies (nobody sends them, and
  // inflating is a DoS vector)
  app.useBodyParser('json', { limit: '1mb', inflate: false });
  app.useBodyParser('urlencoded', {
    limit: '100kb',
    extended: false,
    inflate: false,
  });
  app.set('trust proxy', 1); // real client IP behind a proxy, for the rate limiter

  app.useStaticAssets(resolve(env.UPLOAD_DIR), {
    prefix: '/uploads/',
    immutable: true,
    maxAge: '365d', // names are random UUIDs, never overwritten
    setHeaders: (res: ServerResponse) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Uploaded SVGs can carry scripts: opened directly, they run sandboxed with nothing allowed
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); // shown as <img> by the painel and the links frontend
      // ?download=pedido-12.svg (ERP buttons): save instead of opening. Cross-origin links ignore <a download>.
      const name = new URL(res.req.url ?? '', 'http://x').searchParams
        .get('download')
        ?.replace(/[^\w.-]/g, '');
      if (name)
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    },
  });
  return app;
}

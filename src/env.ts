import { z } from 'zod';

// Base URLs without the trailing slash: "https://x.app/" + "/uploads/…" made "//uploads/…", which express doesn't serve
const base = z.url().transform((v) => v.replace(/\/+$/, ''));
/** Optional variables: set but empty (`KEY=""`, as in .env.example) counts as unset. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema);

// Validated once at startup: a missing/invalid variable fails fast with a clear message.
// New security variables are optional and default to the previous behaviour, so a deploy without them keeps working.
const schema = z.object({
  NODE_ENV: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().default(3333),
  PUBLIC_URL: base,
  APP_URL: base,
  LINKS_URL: base,
  /** Cardápio frontend (cardapio-front): CORS */
  MENU_URL: base.default('https://instantfood.vercel.app'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must have at least 32 characters'),
  UPLOAD_DIR: z.string().default('./uploads'),
  /**
   * Shared secret of the painel/cardápio BFFs: with it, their `X-Client-IP` is trusted for rate limits.
   * Unset = the header is ignored and the socket/proxy IP is used, as before.
   */
  INTERNAL_PROXY_KEY: optional(
    z
      .string()
      .min(32, 'INTERNAL_PROXY_KEY must have at least 32 characters')
      .optional(),
  ),
  /** Length of the codes of NEW plate batches (printed plates keep theirs). */
  PLATE_CODE_LENGTH: optional(z.coerce.number().int().min(4).max(8).default(4)),
  /** "Relacionar usuário existente" for resellers; false = admins only. */
  RESELLER_LINK_ENABLED: optional(z.stringbool().default(true)),
  /** Per-user upload quota (admins and production staff are exempt): number of files and total bytes. */
  UPLOAD_QUOTA_FILES: optional(
    z.coerce.number().int().positive().default(5000),
  ),
  UPLOAD_QUOTA_BYTES: optional(
    z.coerce.number().int().positive().default(524_288_000),
  ),
  /** POST /uploads/cleanup only removes unreferenced files older than this. */
  UPLOAD_ORPHAN_GRACE_HOURS: optional(
    z.coerce.number().int().min(1).default(24),
  ),
  /** POST /stats/prune-hits default: accesses older than this many days are deleted. */
  HIT_RETENTION_DAYS: optional(
    z.coerce.number().int().min(7).max(3650).default(90),
  ),
});

export type Env = z.output<typeof schema>;
export const env = schema.parse(process.env);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Risky but valid settings: logged at startup, never fatal (a running deploy must not stop over them). */
export function envWarnings(e: Env = env): string[] {
  const warnings: string[] = [];
  if (new Set(e.JWT_SECRET).size < 16)
    warnings.push(
      'JWT_SECRET has few distinct characters: use a long random value (48 random bytes, base64url).',
    );
  if (!e.NODE_ENV)
    warnings.push('NODE_ENV is not set (expected "production" in deploys).');
  if (e.NODE_ENV === 'production') {
    for (const key of [
      'PUBLIC_URL',
      'APP_URL',
      'LINKS_URL',
      'MENU_URL',
    ] as const)
      if (e[key].startsWith('http:'))
        warnings.push(`${key} uses http:// in production; use https://.`);
  }
  try {
    const db = new URL(e.DATABASE_URL);
    const local =
      LOCAL_HOSTS.has(db.hostname) || db.hostname.endsWith('.railway.internal');
    if (!local && !db.searchParams.get('sslmode'))
      warnings.push(
        'DATABASE_URL points to a remote host without sslmode: the connection may be unencrypted (add sslmode=require).',
      );
  } catch {
    warnings.push('DATABASE_URL could not be parsed as a URL.');
  }
  return warnings;
}

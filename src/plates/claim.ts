import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** `?k=` of a plate's QR: the activation key (also what people may type). */
export const CLAIM_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** 96 random bits, 16 base64url chars: printed only in the plate's QR (`/p/CODE?k=…`), never stored in clear. */
export const newClaimKey = () => randomBytes(12).toString('base64url');

/** What the database keeps: SHA-256 hex of the key. */
export const hashClaimKey = (key: string) =>
  createHash('sha256').update(key, 'utf8').digest('hex');

/** Constant-time check of a typed/scanned key against the stored hash. */
export function claimKeyMatches(key: string | undefined, hash: string) {
  if (!key || !CLAIM_KEY_RE.test(key) || !/^[0-9a-f]{64}$/.test(hash))
    return false;
  return timingSafeEqual(
    Buffer.from(hashClaimKey(key), 'hex'),
    Buffer.from(hash, 'hex'),
  );
}

export const CLAIM_REFUSED_CLIENT =
  'Esta plaquinha foi feita para outro cliente. Fale com quem vendeu a plaquinha.';
export const CLAIM_REFUSED_KEY =
  'Chave de ativação inválida ou ausente. Escaneie o QR code original da plaquinha.';

/**
 * Whether `me` may claim (activate) an empty plate:
 * - batch made for a client: only that client, or the reseller managing them (admins always);
 * - plate with a key: the key from its QR (admins always);
 * - legacy plate (no key, no client): anyone logged in, as before.
 */
export function claimRefusal(
  me: { id: string; role: string },
  plate: { claimKeyHash: string | null },
  batch: { clientId: string | null; clientManagerId: string | null } | null,
  claimKey: string | undefined,
): string | undefined {
  if (me.role === 'ADMIN') return undefined;
  if (
    batch?.clientId &&
    me.id !== batch.clientId &&
    me.id !== batch.clientManagerId
  )
    return CLAIM_REFUSED_CLIENT;
  if (plate.claimKeyHash && !claimKeyMatches(claimKey, plate.claimKeyHash))
    return CLAIM_REFUSED_KEY;
  return undefined;
}

/** The `k` query value worth passing along (valid format), else undefined. */
export const claimKeyParam = (k: unknown) =>
  typeof k === 'string' && CLAIM_KEY_RE.test(k) ? k : undefined;

/** `k` from what people paste into "Vincular": the plate URL (…/p/CODE?k=…), if any. */
export function claimKeyFromText(raw: string) {
  const match = /[?&]k=([^&#\s]+)/.exec(raw);
  return claimKeyParam(match?.[1]);
}

/** Where an empty plate's scan lands: the setup screen, carrying the QR's key when it had a valid one. */
export const setupUrl = (appUrl: string, code: string, k: unknown) => {
  const key = claimKeyParam(k);
  return `${appUrl}/configurar/${encodeURIComponent(code)}${key ? `?k=${key}` : ''}`;
};

/** The calls key rotation makes, so it runs inside a Prisma transaction (or a fake in tests). */
type RotationDb = {
  plate: {
    findMany(args: {
      where: { batchId: string; activatedAt: null };
      select: { code: true };
    }): Promise<{ code: string }[]>;
    updateMany(args: {
      where: { code: string; batchId: string; activatedAt: null };
      data: { claimKeyHash: string };
    }): Promise<{ count: number }>;
  };
};

/**
 * New activation keys for the empty plates of a batch (lost after the generation screen, B2), returned once as
 * `code -> key`; only their hashes are kept. Each write is guarded on activatedAt, so a plate activated meanwhile
 * keeps its key and is left out. Old keys stop working.
 */
export async function rotateClaimKeys(db: RotationDb, batchId: string) {
  const empty = await db.plate.findMany({
    where: { batchId, activatedAt: null },
    select: { code: true },
  });
  const claimKeys: Record<string, string> = {};
  for (const { code } of empty) {
    const key = newClaimKey();
    const { count } = await db.plate.updateMany({
      where: { code, batchId, activatedAt: null },
      data: { claimKeyHash: hashClaimKey(key) },
    });
    if (count) claimKeys[code] = key;
  }
  return claimKeys;
}

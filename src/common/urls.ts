import { randomInt } from 'node:crypto';

/** "www.loja.com.br" -> "https://www.loja.com.br/". Undefined if it isn't an http(s) address. Same rule as the painel. */
export function normalizeUrl(value: string) {
  const v = value.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return url.hostname.includes('.') ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Already-complete http(s) URL (what the painel sends after normalizing; also rejects javascript:, data:, blob:…). */
export const isHttpUrl = (v: string) =>
  /^https?:\/\//i.test(v) && normalizeUrl(v) !== undefined;

// No 0/O/1/I: codes get typed by hand from the printed plate. 32 symbols, 4 chars ≈ 1M codes (6 ≈ 1G).
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const newPlateCode = (length = 4) =>
  Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Extensions /uploads hands out (see uploads.controller.ts). */
export const UPLOAD_EXTS = ['png', 'jpg', 'gif', 'webp', 'svg', 'pdf'] as const;
type UploadExt = (typeof UPLOAD_EXTS)[number];
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A file uploaded to this API: `${publicUrl}/uploads/<uuid>.<ext>` exactly. Parsed as a URL (not a string prefix),
 * so `%2e%2e`, `?` or `#` can't turn it into another route of the API.
 */
export function isUploadUrl(
  value: string,
  publicUrl: string,
  exts: readonly UploadExt[] = UPLOAD_EXTS,
) {
  try {
    const url = new URL(value);
    const base = new URL(publicUrl);
    const prefix = base.pathname
      .replace(/\/+$/, '')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const name = new RegExp(
      `^${prefix}/uploads/${UUID}\\.(${exts.join('|')})$`,
    );
    return (
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !value.includes('?') &&
      !value.includes('#') &&
      name.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** Plate code from what people type or paste: the code itself or the plate URL (…/p/ABCD). */
export function plateCode(raw: string) {
  const code = (raw.match(/\/p\/(\w+)/)?.[1] ?? raw).trim().toUpperCase();
  return /^[A-Z0-9]{4,12}$/.test(code) ? code : undefined;
}

/** YouTube video id from watch, youtu.be, shorts or embed links (same as the painel). */
export const youtubeId = (url: string) =>
  url.match(/(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live)\/)([\w-]{11})/)?.[1];

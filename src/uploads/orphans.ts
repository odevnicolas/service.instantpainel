/** "<uuid>.<ext>" as /uploads names its files. */
export const UPLOAD_NAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/;
const UPLOAD_REF =
  /\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5})/gi;

/** Upload file names referenced anywhere inside a value (page/menu JSON, a URL, a list of URLs). */
export function uploadNamesIn(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return [...text.matchAll(UPLOAD_REF)].map((m) => m[1].toLowerCase());
}

/** Everything that keeps an upload alive: links pages, menus, batch art and production orders. */
export type UploadReferences = {
  pages: { content: unknown }[];
  menus: { content: unknown }[];
  batches: { art: string | null }[];
  orders: { files: string[] }[];
};

export function referencedUploads(refs: UploadReferences) {
  const names = new Set<string>();
  const add = (v: unknown) => uploadNamesIn(v).forEach((n) => names.add(n));
  refs.pages.forEach((p) => add(p.content));
  refs.menus.forEach((m) => add(m.content));
  refs.batches.forEach((b) => add(b.art));
  refs.orders.forEach((o) => add(o.files));
  return names;
}

/** Uploads nobody references and older than `cutoff` (recent ones may belong to a page still being edited). */
export function findOrphans<T extends { filename: string; createdAt: Date }>(
  uploads: T[],
  referenced: Set<string>,
  cutoff: Date,
) {
  return uploads.filter(
    (u) => u.createdAt < cutoff && !referenced.has(u.filename.toLowerCase()),
  );
}

/** Why an upload of `size` bytes is over the quota, or undefined when it fits. */
export function quotaRefusal(
  usage: { files: number; bytes: number },
  size: number,
  limits: { files: number; bytes: number },
) {
  if (usage.files >= limits.files)
    return `Você atingiu o limite de ${limits.files} arquivos enviados. Exclua arquivos que não usa mais.`;
  if (usage.bytes + size > limits.bytes)
    return `Você atingiu o limite de ${Math.round(limits.bytes / 1024 / 1024)} MB em arquivos enviados. Exclua arquivos que não usa mais.`;
  return undefined;
}

export const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
};

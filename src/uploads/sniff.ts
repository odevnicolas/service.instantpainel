/** File types /uploads accepts, told by content (the client's Content-Type can't be trusted). */
export type UploadKind = 'png' | 'jpg' | 'gif' | 'webp' | 'pdf' | 'svg';

/** BOM, XML declaration (not other `<?xml-…?>` instructions), comments and an SVG DOCTYPE (with an internal subset, as Illustrator writes it) before the root. */
const PROLOG =
  /^(?:\uFEFF|\s+|<\?xml(?:\s[\s\S]*?)?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+svg(?:[^[>]|\[[\s\S]*?\])*>)*/i;

/** File type from its first bytes. SVG only when the document's root element is <svg>. */
export function sniff(buf: Buffer): UploadKind | undefined {
  const head = (n: number) => buf.subarray(0, n);
  if (head(4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (head(3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (head(4).toString('latin1') === 'GIF8') return 'gif';
  if (
    head(4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'webp';
  if (head(5).toString('latin1') === '%PDF-') return 'pdf';
  // Served sandboxed (see app.setup.ts); the root must be <svg>, not an HTML page that merely contains one
  const text = head(64 * 1024).toString('utf8');
  if (/^<svg[\s>/]/i.test(text.replace(PROLOG, ''))) return 'svg';
}

/** Elements that run code or embed documents (any namespace prefix: `<x:script>` is a script when x is SVG/XHTML). */
const ACTIVE_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'embed',
  'object',
  'html',
  'body',
  'handler',
]);
/** Animations that can rewrite a link (to javascript:) at runtime. */
const ANIMATIONS = new Set(['set', 'animate']);
const TARGETS_HREF = /\battributeName\s*=\s*["']?(?:[\w.-]+:)?href\b/i;
/** `on…=` among a tag's attributes (quoted values already blanked out). */
const EVENT_HANDLER = /[\s"'/]on[a-z]+\s*=/i;
/** DTD entities whose value carries a script scheme or markup (`<!ENTITY j "javascript">` + `href="&j;:…"`). */
const ACTIVE_ENTITY_VALUE = /javascript|vbscript|\bscript\b|\bon[a-z]+\s*=/i;
const SCRIPT_SCHEME = /(?:javascript|vbscript):/i;

/** Markup whose body is not attributes: it ends at its own terminator, and quotes inside it mean nothing. */
const OPAQUE: [string, string][] = [
  ['!--', '-->'],
  ['![CDATA[', ']]>'],
  ['?', '?>'],
];

/**
 * Every markup token of the document, from "<" to the ">" that closes it, in one linear pass (a regex with
 * quoted-value alternation over 10 MB can backtrack quadratically). In element tags and declarations a ">" inside a
 * quoted value doesn't end the token; comments, CDATA and processing instructions end at their own terminator, so an
 * apostrophe in a comment can't hide the tags after it. Yields the text after "<" (terminator excluded).
 */
function* tags(text: string) {
  let i = text.indexOf('<');
  while (i !== -1) {
    const opaque = OPAQUE.find(([open]) => text.startsWith(open, i + 1));
    if (opaque) {
      const end = text.indexOf(opaque[1], i + 1 + opaque[0].length);
      yield text.slice(i + 1, end === -1 ? text.length : end);
      if (end === -1) return;
      i = text.indexOf('<', end + opaque[1].length);
      continue;
    }
    let j = i + 1;
    let quote = '';
    for (; j < text.length; j++) {
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>' || ch === '<') break;
    }
    yield text.slice(i + 1, j);
    i = j < text.length ? text.indexOf('<', text[j] === '<' ? j : j + 1) : -1;
  }
}

/** Numeric character references decoded (`&#106;` / `&#x6a;` → `j`), as the XML parser does before reading a URL. */
const decodeNumericEntities = (text: string) =>
  text.replace(/&#(x[0-9a-f]{1,8}|\d{1,10});?/gi, (_, n: string) => {
    const code =
      n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

/** Whether one markup token makes the document active. */
function activeTag(tag: string) {
  const raw = /^\/?([^\s/>]+)/.exec(tag)?.[1]?.toLowerCase() ?? '';
  if (raw === '?xml-stylesheet') return true; // loads/applies external code
  if (raw === '!entity')
    return ACTIVE_ENTITY_VALUE.test(decodeNumericEntities(tag));
  if (raw.startsWith('!') || raw.startsWith('?')) return false; // comments, DOCTYPE, <?xml …?>
  const name = raw.slice(raw.indexOf(':') + 1); // drop a namespace prefix
  if (ACTIVE_ELEMENTS.has(name)) return true;
  const attrs = tag.replace(/"[^"]*"|'[^']*'/g, '""');
  if (ANIMATIONS.has(name) && TARGETS_HREF.test(tag)) return true;
  return EVENT_HANDLER.test(attrs);
}

const ENTITY_DECL = /^!ENTITY\s+([\w.:-]+)\s+(?:"([^"]*)"|'([^']*)')/i;

/**
 * The document with its internal entities expanded (`<!ENTITY j "jav">` + `&j;ascript:`), as the XML parser does.
 * Undefined when the expansion blows up (nested "entity bomb"): treated as active.
 */
function expandEntities(text: string, entities: Map<string, string>) {
  let expanded = text;
  for (let round = 0; round < 5 && entities.size; round++) {
    const next = expanded.replace(
      /&([\w.:-]+);/g,
      (ref, name: string) => entities.get(name) ?? ref,
    );
    if (next === expanded) break;
    if (next.length > text.length * 2 + 1_000_000) return undefined;
    expanded = next;
  }
  return expanded;
}

/** What makes an SVG run code when opened as a document. Embedded images (data:image/…) and plain entities stay allowed. */
export const hasActiveSvgContent = (buf: Buffer) => {
  const text = buf.toString('utf8');
  const entities = new Map<string, string>();
  for (const tag of tags(text)) {
    if (activeTag(tag)) return true;
    const decl = ENTITY_DECL.exec(tag);
    if (decl)
      entities.set(decl[1], decodeNumericEntities(decl[2] ?? decl[3] ?? ''));
  }
  const expanded = expandEntities(text, entities);
  if (expanded === undefined) return true;
  if (expanded !== text)
    for (const tag of tags(expanded)) if (activeTag(tag)) return true;
  // Browsers drop tabs/newlines/controls inside a URL scheme ("java&#x09;script:"), after entities are decoded
  const flat = decodeNumericEntities(expanded).replace(
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0020]+/g,
    '',
  );
  return SCRIPT_SCHEME.test(flat);
};

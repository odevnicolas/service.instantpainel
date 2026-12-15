import { isHttpUrl, isUploadUrl, newPlateCode, plateCode } from './urls';

const API = 'https://api.example.com';
const ID = '3f2b8c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f';

describe('isUploadUrl', () => {
  it('accepts files handed out by /uploads', () => {
    for (const ext of ['png', 'jpg', 'gif', 'webp', 'svg', 'pdf'])
      expect(isUploadUrl(`${API}/uploads/${ID}.${ext}`, API)).toBe(true);
  });

  it('rejects other hosts, other names and anything that normalizes elsewhere', () => {
    const bad = [
      `https://evil.example.com/uploads/${ID}.png`,
      `${API}.evil.com/uploads/${ID}.png`,
      `${API}/uploads/logo.png`,
      `${API}/uploads/${ID}.html`,
      `${API}/uploads/../r/ABCD`,
      `${API}/uploads/%2e%2e/r/ABCD`,
      `${API}/uploads/%2E%2E/r/ABCD`,
      `${API}/uploads/${ID}.png?download=x`,
      `${API}/uploads/${ID}.png#x`,
      `${API}/uploads/${ID}.png/`,
      `https://user:pass@api.example.com/uploads/${ID}.png`,
      `https://user@api.example.com/uploads/${ID}.png`,
      `blob:${API}/abc`,
      'not a url',
    ];
    for (const url of bad) expect(isUploadUrl(url, API)).toBe(false);
  });

  it('honours a PUBLIC_URL with a path prefix', () => {
    const base = 'https://x.example.com/api';
    expect(isUploadUrl(`${base}/uploads/${ID}.png`, base)).toBe(true);
    expect(isUploadUrl(`https://x.example.com/uploads/${ID}.png`, base)).toBe(
      false,
    );
  });

  it('limits the extensions when asked (orders: png, pdf, svg)', () => {
    const exts = ['png', 'pdf', 'svg'] as const;
    expect(isUploadUrl(`${API}/uploads/${ID}.svg`, API, exts)).toBe(true);
    expect(isUploadUrl(`${API}/uploads/${ID}.jpg`, API, exts)).toBe(false);
  });
});

describe('plate codes', () => {
  it('draws codes of the asked length from the unambiguous alphabet', () => {
    expect(newPlateCode()).toMatch(/^[2-9A-HJ-NP-Z]{4}$/);
    expect(newPlateCode(6)).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
    expect(plateCode(newPlateCode(8))).toBeDefined();
  });
});

describe('isHttpUrl', () => {
  it('keeps rejecting dangerous schemes', () => {
    for (const v of [
      'javascript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      'file:///etc/passwd',
    ])
      expect(isHttpUrl(v)).toBe(false);
    expect(isHttpUrl('https://loja.com.br/')).toBe(true);
  });
});

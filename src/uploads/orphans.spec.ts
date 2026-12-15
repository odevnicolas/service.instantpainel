import {
  findOrphans,
  quotaRefusal,
  referencedUploads,
  uploadNamesIn,
} from './orphans';

const A = '11111111-1111-4111-8111-111111111111.png';
const B = '22222222-2222-4222-8222-222222222222.svg';
const C = '33333333-3333-4333-8333-333333333333.pdf';
const D = '44444444-4444-4444-8444-444444444444.webp';
const E = '55555555-5555-4555-8555-555555555555.jpg';
const API = 'https://api.example.com';

describe('upload references (BE-07)', () => {
  it('finds names in page content, menu content, batch art and order files', () => {
    const refs = referencedUploads({
      pages: [
        {
          content: {
            logo: { src: `${API}/uploads/${A}` },
            blocks: [{ type: 'gallery', images: [`${API}/uploads/${B}`] }],
          },
        },
      ],
      menus: [
        {
          content: {
            logo: '',
            categories: [{ items: [{ image: `${API}/uploads/${C}` }] }],
          },
        },
      ],
      batches: [{ art: `${API}/uploads/${D}` }, { art: null }],
      orders: [{ files: [`${API}/uploads/${A}`] }],
    });
    expect([...refs].sort()).toEqual([A, B, C, D].sort());
    expect(refs.has(E)).toBe(false);
  });

  it('ignores names outside /uploads/ and non-upload text', () => {
    expect(uploadNamesIn(`https://cdn.x/${A}`)).toEqual([]);
    expect(uploadNamesIn(null)).toEqual([]);
    expect(uploadNamesIn({ text: 'nada' })).toEqual([]);
  });

  it('orphans: unreferenced and older than the grace period only', () => {
    const cutoff = new Date('2026-12-13T00:00:00Z');
    const uploads = [
      { filename: A, createdAt: new Date('2026-12-01') }, // referenced
      { filename: E, createdAt: new Date('2026-12-01') }, // orphan
      { filename: D, createdAt: new Date('2026-12-14') }, // too recent (page still being edited)
    ];
    expect(
      findOrphans(uploads, new Set([A]), cutoff).map((u) => u.filename),
    ).toEqual([E]);
  });
});

describe('upload quota', () => {
  const limits = { files: 3, bytes: 1000 };
  it('lets files in while both limits hold', () => {
    expect(quotaRefusal({ files: 2, bytes: 500 }, 500, limits)).toBeUndefined();
  });
  it('refuses past the file count or the byte total', () => {
    expect(quotaRefusal({ files: 3, bytes: 0 }, 1, limits)).toMatch(
      /3 arquivos/,
    );
    expect(quotaRefusal({ files: 0, bytes: 900 }, 101, limits)).toMatch(/MB/);
  });
});

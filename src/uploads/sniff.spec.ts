import { hasActiveSvgContent, sniff } from './sniff';

const svg = (s: string) => Buffer.from(s, 'utf8');

describe('sniff', () => {
  it('tells raster and PDF files by their magic bytes', () => {
    expect(sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe(
      'png',
    );
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
    expect(sniff(Buffer.from('GIF89a', 'latin1'))).toBe('gif');
    expect(sniff(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('webp');
    expect(sniff(Buffer.from('%PDF-1.7', 'latin1'))).toBe('pdf');
  });

  it('accepts SVGs whose root is <svg>, with the prolog design tools write', () => {
    expect(sniff(svg('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg');
    const illustrator = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
]>
<svg version="1.1" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>`;
    expect(sniff(svg(illustrator))).toBe('svg');
  });

  it('only skips the XML declaration, not other <?xml-…?> instructions', () => {
    expect(
      sniff(svg('<?xml-stylesheet href="x.xsl" type="text/xsl"?><svg/>')),
    ).toBeUndefined();
    expect(sniff(svg('<?xml version="1.0"?><svg/>'))).toBe('svg');
  });

  it('rejects HTML that merely contains an <svg>, and unknown content', () => {
    expect(sniff(svg('<html><body><svg></svg></body></html>'))).toBeUndefined();
    expect(sniff(svg('<!doctype html><svg></svg>'))).toBeUndefined();
    expect(sniff(svg('hello'))).toBeUndefined();
    expect(sniff(Buffer.alloc(0))).toBeUndefined();
  });
});

describe('hasActiveSvgContent', () => {
  it('lets plain logos and cut files through (embedded images and text included)', () => {
    const plain = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <image xlink:href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/>
  <text x="0" y="10">one = two, call us online</text>
  <path d="M0 0L10 10" stroke="#000"/></svg>`;
    expect(hasActiveSvgContent(svg(plain))).toBe(false);
  });

  it('flags scripts, event handlers and javascript: links', () => {
    const active = [
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"></svg>',
      '<svg><rect width="1" ONCLICK = "x()"/></svg>',
      '<svg><a href="javascript:alert(1)"><text>x</text></a></svg>',
      '<svg><foreignObject><div>x</div></foreignObject></svg>',
      '<svg><iframe src="https://x"/></svg>',
      '<svg><a><animate attributeName="href" to="javascript:x"/></a></svg>',
    ];
    for (const s of active) expect(hasActiveSvgContent(svg(s))).toBe(true);
  });

  it('keeps accepting Illustrator exports (DOCTYPE entities used as namespaces)', () => {
    const ai = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
  <!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
  <!ENTITY ns_graphs "http://ns.adobe.com/Graphs/1.0/">
  <!ENTITY ns_vars "http://ns.adobe.com/Variables/1.0/">
  <!ENTITY ns_imrep "http://ns.adobe.com/ImageReplacement/1.0/">
  <!ENTITY ns_sfw "http://ns.adobe.com/SaveForWeb/1.0/">
  <!ENTITY ns_custom "http://ns.adobe.com/GenericCustomNamespace/1.0/">
  <!ENTITY ns_adobe_xpath "http://ns.adobe.com/XPath/1.0/">
]>
<svg version="1.1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns:graph="&ns_graphs;"
  xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px" viewBox="0 0 100 100">
<!-- it's a comment with an apostrophe -->
<style type="text/css">.st0{fill:#E30613;}</style>
<image width="10" height="10" xlink:href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="/>
<text x="0" y="10">Don't stop: "one = two" &amp; online</text>
<path class="st0" d="M0 0h10v10z"/>
</svg>`;
    expect(sniff(svg(ai))).toBe('svg');
    expect(hasActiveSvgContent(svg(ai))).toBe(false);
  });
});

describe('hasActiveSvgContent: bypasses closed (cross-review CR-A2)', () => {
  const active = (s: string) => hasActiveSvgContent(svg(s));

  it('1. namespace-prefixed elements', () => {
    expect(
      active(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></svg>',
      ),
    ).toBe(true);
    expect(
      active(
        '<svg xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script></svg>',
      ),
    ).toBe(true);
    expect(active('<svg><s:foreignObject/></svg>')).toBe(true);
    expect(active('<svg><h:iframe src="x"/></svg>')).toBe(true);
    expect(
      active(
        '<svg><a><s:set attributeName="xlink:href" to="javascript:x"/></a></svg>',
      ),
    ).toBe(true);
    expect(
      active('<svg><a><s:animate attributeName="href" values="x"/></a></svg>'),
    ).toBe(true);
  });

  it('2. ">" inside a quoted attribute before an event handler', () => {
    expect(active('<svg title="a>b" onload="alert(1)"></svg>')).toBe(true);
    expect(active("<svg><g data-x='>' onclick='x()'/></svg>")).toBe(true);
  });

  it('3. numeric character references and controls inside the scheme', () => {
    expect(
      active(
        '<svg><a href="&#x6a;avascript:alert(1)"><text>x</text></a></svg>',
      ),
    ).toBe(true);
    expect(
      active(
        '<svg><a href="&#106;avascript:alert(1)"><text>x</text></a></svg>',
      ),
    ).toBe(true);
    expect(
      active(
        '<svg><a href="java&#x09;script:alert(1)"><text>x</text></a></svg>',
      ),
    ).toBe(true);
    expect(
      active('<svg><a href="java\nscript:alert(1)"><text>x</text></a></svg>'),
    ).toBe(true);
  });

  it('4. <?xml-stylesheet?> processing instructions', () => {
    expect(
      active(
        '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="data:text/xml,x"?><svg/>',
      ),
    ).toBe(true);
  });

  it('5. DTD entities carrying a script scheme or markup, even split or encoded', () => {
    expect(
      active(
        '<!DOCTYPE svg [<!ENTITY j "javascript">]><svg><a href="&j;:alert(1)"/></svg>',
      ),
    ).toBe(true);
    expect(
      active(
        '<!DOCTYPE svg [<!ENTITY a "jav"><!ENTITY b "ascr"><!ENTITY c "ipt">]><svg><a href="&a;&b;&c;:alert(1)"/></svg>',
      ),
    ).toBe(true);
    expect(
      active(
        '<!DOCTYPE svg [<!ENTITY j "java&#x73;cript">]><svg><a href="&j;:x"/></svg>',
      ),
    ).toBe(true);
    expect(
      active(
        '<!DOCTYPE svg [<!ENTITY s "<script>alert(1)</script>">]><svg>&s;</svg>',
      ),
    ).toBe(true);
  });

  it('an apostrophe in a comment cannot hide the tags after it', () => {
    expect(
      active("<svg><!-- it's --><script>alert(1)</script><g a='x'/></svg>"),
    ).toBe(true);
  });

  it('runs in linear time on pathological input (10 MB without ">")', () => {
    const evil = Buffer.from('<svg ' + '<a "x" '.repeat(1_400_000));
    const t = Date.now();
    hasActiveSvgContent(evil);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

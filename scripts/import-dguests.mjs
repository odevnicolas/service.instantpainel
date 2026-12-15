// Imports a dguests.com.br menu into a "Cardápio" (POST /menus; PUT when the slug already exists).
// Photos are copied into this API's uploads, so the menu doesn't depend on dguests' servers.
//
//   API=http://localhost:3333 EMAIL=... PASSWORD=... node scripts/import-dguests.mjs CHICODOCARANGUEJOSUL chico-do-caranguejo-sul
//
// The menu belongs to the user that logs in. Only for restaurants that authorized using their menu.

const [username, slug] = process.argv.slice(2);
const { API = 'http://localhost:3333', EMAIL, PASSWORD } = process.env;
if (!username || !slug || !EMAIL || !PASSWORD) {
  console.error('Uso: API=... EMAIL=... PASSWORD=... node scripts/import-dguests.mjs <usuario-dguests> <slug>');
  process.exit(1);
}

const DG = { headers: { origin: 'https://www.dguests.com.br', 'user-agent': 'Mozilla/5.0' } };
const json = async (res) => {
  if (!res.ok) throw new Error(`${res.status} ${res.url}: ${await res.text()}`);
  return res.status === 204 ? undefined : res.json();
};

const [data, profile] = await Promise.all([
  fetch(`https://dguests-api.com/prod2/getUsoCardapio/${username}`, DG).then(json),
  fetch(`https://dguests-api.com/prod/findUserByUserName/${username}`, DG).then(json),
]);

const { token } = await json(
  await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  }),
);
const auth = { authorization: `Bearer ${token}` };

/** Downloads a dguests photo and re-uploads it here; '' when it can't be fetched. */
async function copy(url) {
  try {
    const res = await fetch(url, DG);
    if (!res.ok) return '';
    const blob = await res.blob();
    for (;;) {
      const form = new FormData();
      form.append('file', blob, 'foto');
      const up = await fetch(`${API}/uploads`, { method: 'POST', headers: auth, body: form });
      if (up.status !== 429) return (await json(up)).url;
      await new Promise((r) => setTimeout(r, 15_000)); // 300 requests/min per IP: wait for the window
    }
  } catch {
    return '';
  }
}

/** Runs `fn` over `list` with a few at a time (the API rate-limits per IP). */
async function pool(list, fn, size = 4) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < list.length) {
      const n = i++;
      out[n] = await fn(list[n]);
    }
  }));
  return out;
}

const clean = (s) => (s ?? '').replace(/\r/g, '').replace(/\n\s*\.\s*$/, '').trim();
const photo = (foto) => foto && `https://www.dg-media.com.br/cardapio/${foto.replace(/\.\w+(\?|$)/, '.webp$1')}`;

// dguests' boolean flag → our tag (`gluten`/`lactose` there mean "sem", `comGluten`/`comLactose` mean "contém")
const TAGS = {
  comGluten: 'gluten', comLactose: 'lactose', leite: 'leite', ovo: 'ovo', soja: 'soja', peixe: 'peixe',
  crustaceos: 'crustaceos', amendoas: 'amendoas', castanhas: 'castanhas', corantes: 'corante', pimenta: 'pimenta',
  alcool: 'alcool', vegetariano: 'vegetariano', vegano: 'vegano', gluten: 'sem-gluten', lactose: 'sem-lactose',
  semAcucar: 'sem-acucar',
};

const products = data.categoria.flatMap((c) => c.estFinProdutos);
console.log(`${data.categoria.length} categorias, ${products.length} itens: copiando fotos…`);
let done = 0;
const images = new Map(
  await pool(products.filter((p) => p.foto), async (p) => {
    const url = await copy(photo(p.foto));
    if (++done % 25 === 0) console.log(`  ${done} fotos`);
    return [p.id, url];
  }),
);

const categories = data.categoria.map((c) => {
  const groups = new Map(c.EstFinCategoriaGrupos.map((g) => [g.id, g]));
  // Items of the same group together, groups in their order; items without a group first
  const order = (p) => groups.get(p.id_grupo)?.ordem ?? -1;
  const items = [...c.estFinProdutos].sort((a, b) => order(a) - order(b));
  const title = clean(c.titulo);
  return {
    id: String(c.id),
    title,
    note: clean(c.observacao),
    image: '',
    // dguests' Happy Hour says "todos os dias das 17h às 19:30"; adjust in the painel
    hours: /happy hour/i.test(title) ? { days: [0, 1, 2, 3, 4, 5, 6], from: '17:00', to: '19:30' } : null,
    items: items.map((p) => ({
      id: String(p.id),
      name: clean(p.titulo).slice(0, 120),
      description: clean(p.detalhe).slice(0, 1000),
      price: p.ocultar_preco || p.preco == null ? null : Math.round(p.preco * 100),
      // Copo/Jarra, Dose/Garrafa, Cachaça/Vodka…
      prices: p.ocultar_preco ? [] : (p.estFinProdutosPrecos ?? [])
        .filter((x) => clean(x.nome) && x.preco != null)
        .slice(0, 10)
        .map((x) => ({ name: clean(x.nome).slice(0, 40), price: Math.round(x.preco * 100) })),
      image: images.get(p.id) ?? '',
      group: clean(groups.get(p.id_grupo)?.titulo).slice(0, 80),
      tags: Object.entries(TAGS).filter(([flag]) => p[flag]).map(([, tag]) => tag),
      serves: Math.min(Math.max(p.qtd_pessoas | 0, 0), 50),
    })),
  };
});

const menu = {
  slug,
  title: clean(profile.nome).slice(0, 100),
  logo: profile.foto ? await copy(`https://dg-media.com.br/avatars/${profile.foto}`) : '',
  address: clean(profile.endereco).slice(0, 300),
  instagram: clean(profile.instagram).replace(/^@|\/+$/g, ''),
  facebook: clean(profile.facebook).replace(/\/+$/g, ''),
  whatsapp: (profile.celular ?? '').replace(/\D/g, '').replace(/^(?!55)(\d{10,11})$/, '55$1'),
  wifiName: clean(profile.UsoCardapio?.wifiRede).slice(0, 60),
  wifiPassword: clean(profile.UsoCardapio?.wifi).slice(0, 60),
  color: /^#[0-9a-f]{6}$/i.test(data.cardapio?.corCardapio ?? '') ? data.cardapio.corCardapio : '#c13200',
  categories,
};

const body = { headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(menu) };
const created = await fetch(`${API}/menus`, { method: 'POST', ...body });
if (created.status === 409) await json(await fetch(`${API}/menus/${slug}`, { method: 'PUT', ...body }));
else await json(created);
console.log(`Pronto: ${categories.length} categorias, ${products.length} itens, ${[...images.values()].filter(Boolean).length} fotos → /c/${slug}`);

import { z } from 'zod';
import { plateCode } from '../common/urls';
import { file } from '../common/files';

// Mirror of the Menu contract in cardapio-front (app/cardapios/types.ts). Keep both in sync.

const text = (max: number) => z.string().trim().max(max);
const id = z.string().min(1).max(64);
const optionalFile = z.union([z.literal(''), file]);
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido: use HH:MM.');

/** When a category opens (Happy Hour…), in Brasília time. `to` before `from` = ends after midnight. */
const hours = z
  .object({
    /** 0 = domingo … 6 = sábado */
    days: z
      .array(z.number().int().min(0).max(6))
      .min(1, 'Escolha pelo menos um dia do horário.')
      .max(7),
    from: time,
    to: time,
  })
  .refine(
    (h) => h.from !== h.to,
    'O horário precisa terminar depois de começar.',
  );

/** Allergens / dietary info shown as icons on the dish. Mirror of TAG_LABEL in cardapio-front. */
export const ITEM_TAGS = [
  'gluten',
  'lactose',
  'leite',
  'ovo',
  'soja',
  'peixe',
  'crustaceos',
  'amendoas',
  'castanhas',
  'corante',
  'pimenta',
  'alcool',
  'vegetariano',
  'vegano',
  'sem-gluten',
  'sem-lactose',
  'sem-acucar',
] as const;

const item = z.object({
  id,
  name: text(120).min(1, 'Informe o nome do item.'),
  description: text(1000),
  /** In cents; null = no price shown */
  price: z.number().int().min(0).max(100_000_000).nullable(),
  /** Named prices ("Copo", "Jarra"; "Dose", "Garrafa"…); when present they're shown instead of `price` */
  prices: z
    .array(
      z.object({
        name: text(40).min(1, 'Informe o nome da opção de preço.'),
        price: z.number().int().min(0).max(100_000_000),
      }),
    )
    .max(10)
    .default([]),
  image: optionalFile,
  /** Sub-heading inside the category ("Chopps", "Cervejas long neck"…); '' = none */
  group: text(80),
  tags: z.array(z.enum(ITEM_TAGS)).max(ITEM_TAGS.length).default([]),
  /** How many people it serves; 0 = not shown */
  serves: z.number().int().min(0).max(50).default(0),
});

const category = z.object({
  id,
  title: text(80).min(1, 'Informe o nome da categoria.'),
  note: text(500),
  image: optionalFile,
  hours: hours.nullable(),
  items: z.array(item).max(300),
});

export const menuSchema = z.object({
  slug: z
    .string()
    .max(60)
    .regex(
      /^[a-z0-9]+(-[a-z0-9]+)*$/,
      'Use letras minúsculas, números e hífen no link do cardápio.',
    ),
  title: text(100).min(1, 'Informe o nome do cardápio.'),
  logo: optionalFile,
  color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Cor inválida.'),
  // Contact icons under the title (mirror of MenuContact in cardapio-front)
  address: text(300).default(''),
  /** Profile names, without @ or URL */
  instagram: z
    .string()
    .trim()
    .regex(/^[\w.]{0,60}$/, 'Instagram: só o nome do perfil, sem @.')
    .default(''),
  facebook: z
    .string()
    .trim()
    .regex(/^[\w.-]{0,80}$/, 'Facebook: só o nome da página.')
    .default(''),
  /** Digits with country code: 5585999999999 */
  whatsapp: z
    .string()
    .trim()
    .regex(/^(\d{10,15})?$/, 'WhatsApp: só números, com DDI e DDD.')
    .default(''),
  wifiName: text(60).default(''),
  wifiPassword: text(60).default(''),
  categories: z.array(category).max(60),
});
export type MenuBody = z.output<typeof menuSchema>;

/** How far ahead a reservation may be made: past dates or far-off ones would hold the plate on the menu. */
export const RESERVATION_MAX_DAYS = 366;

export const reservationSchema = z.object({
  /** Plate code (or its URL, …/p/GZPZ) */
  table: z
    .string()
    .max(200)
    .transform((v) => plateCode(v) ?? '')
    .refine(Boolean, 'Informe o código da plaquinha (ex.: GZPZ).'),
  date: z.iso
    .date('Data inválida.')
    .refine(
      (d) => reservationDateAllowed(d),
      `A data deve ser de hoje até ${RESERVATION_MAX_DAYS} dias à frente.`,
    ),
  name: text(100).min(1, 'Informe o nome do aniversariante.'),
  message: text(500).min(1, 'Escreva a mensagem.'),
});

/** "2026-12-11" in Brasília: the day reservations are matched against. */
export const today = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    now,
  );

/** "YYYY-MM-DD" from today (Brasília) up to RESERVATION_MAX_DAYS ahead. */
export function reservationDateAllowed(date: string, now = new Date()) {
  const first = today(now);
  const last = new Date(`${first}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + RESERVATION_MAX_DAYS);
  return date >= first && date <= last.toISOString().slice(0, 10);
}

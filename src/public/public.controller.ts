import {
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/auth';
import { PerClient, TrustedClientIp } from '../common/throttler';
import { env } from '../env';
import { brasiliaNow, isOpen, type Hours } from '../menus/hours';
import { today } from '../menus/menu.schema';
import { PrismaService } from '../prisma.service';
import { setupUrl } from '../plates/claim';
import { HitDedupe } from './hit-dedupe';

/** No login: what plates (QR/NFC) and the public links frontend call. */
@Public()
@Controller()
export class PublicController {
  private readonly hits = new HitDedupe();

  constructor(private readonly prisma: PrismaService) {}

  /** Whether this access should be counted (repeats of a known client within 30 s aren't). */
  private counts(client: string | undefined, key: string) {
    return !client || this.hits.first(`${client}|${key}`);
  }

  /**
   * Target of every plate: counts the access and redirects to the linked page, the plate's own link,
   * or the setup screen when the plate is still empty (or active without a destination).
   * The painel's /p/[id] route forwards here, so printed QR codes keep pointing at the painel domain.
   */
  @Get('r/:code')
  async redirect(
    @Param('code') raw: string,
    @Res() res: Response,
    @Query('k') k?: unknown,
    @TrustedClientIp() client?: string,
  ) {
    const code = raw.toUpperCase();
    const plate = await this.prisma.plate.findUnique({
      where: { code },
      select: {
        code: true,
        activatedAt: true,
        link: true,
        page: { select: { id: true, slug: true } },
      },
    });
    if (!plate)
      return res.status(404).type('text').send('Plaquinha não encontrada.');

    const target = !plate.activatedAt
      ? undefined
      : plate.page
        ? `${env.LINKS_URL}/${plate.page.slug}?via=placa` // counted here: the links page must not count it again as a direct visit
        : plate.link;
    // Empty plate: to the setup screen, with the QR's activation key (?k=) when it carried a valid one
    if (!target) {
      res.setHeader('Cache-Control', 'no-store');
      return res.redirect(302, setupUrl(env.APP_URL, code, k));
    }

    // ponytail: no bot filtering; repeats of a known client within 30 s count once (see HitDedupe)
    if (this.counts(client, `r:${code}`))
      await this.prisma.hit.create({
        data: { plateCode: code, pageId: plate.page?.id },
      });
    res.setHeader('Cache-Control', 'no-store'); // each scan must reach us to be counted
    return res.redirect(302, target);
  }

  /** Plate status for "Ativar produto" / "Configurar plaquinha". */
  @Get('public/plates/:code')
  @PerClient(30) // tells empty plates from active ones: no scanning the code space
  async plate(@Param('code') raw: string) {
    const plate = await this.prisma.plate.findUnique({
      where: { code: raw.toUpperCase() },
      select: {
        code: true,
        activatedAt: true,
        claimKeyHash: true,
        batch: { select: { google: true } },
      },
    });
    if (!plate) throw new NotFoundException('Código não encontrado.');
    return {
      code: plate.code,
      status: plate.activatedAt ? 'active' : 'empty',
      /** Google review plate: activation only offers the review link */
      google: plate.batch?.google ?? false,
      /** Activation needs the key printed in the plate's QR (?k=) */
      requiresClaimKey: Boolean(plate.claimKeyHash),
    };
  }

  /** Direct visit to a page's link (not through a plate): the links frontend reports it after rendering. */
  @Post('public/pages/:slug/hits')
  @HttpCode(204)
  async pageHit(
    @Param('slug') slug: string,
    @Headers('user-agent') ua = '',
    @TrustedClientIp() client?: string,
  ) {
    // Link previews (WhatsApp, Facebook, search engines) fetch the page too; they aren't people
    if (
      /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|headless/i.test(
        ua,
      )
    )
      return;
    const page = await this.prisma.page.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!page) throw new NotFoundException('Página não encontrada.');
    if (this.counts(client, `l:${page.id}`))
      await this.prisma.hit.create({ data: { pageId: page.id } });
  }

  /** What the public links frontend renders (LinkPage without the access list). */
  @Get('public/pages/:slug')
  async page(@Param('slug') slug: string) {
    const page = await this.prisma.page.findUnique({
      where: { slug },
      select: { slug: true, title: true, content: true, updatedAt: true },
    });
    if (!page) throw new NotFoundException('Página não encontrada.');
    return {
      ...(page.content as object),
      slug: page.slug,
      title: page.title,
      updatedAt: page.updatedAt,
    };
  }

  /**
   * What the public menu (cardapio-front /c/:slug) renders. With ?mesa=, today's birthday reservation for that table
   * comes along (the menu shows its message first). Each category says whether it's open now (Brasília time).
   */
  @Get('public/menus/:slug')
  async menu(@Param('slug') slug: string, @Query('mesa') table?: string) {
    const menu = await this.prisma.menu.findUnique({
      where: { slug },
      select: { id: true, slug: true, title: true, content: true },
    });
    if (!menu) throw new NotFoundException('Cardápio não encontrado.');
    const birthday =
      typeof table === 'string' && table.trim()
        ? await this.prisma.menuReservation.findFirst({
            where: {
              menuId: menu.id,
              table: table.trim().toUpperCase(), // plate codes are stored uppercase
              date: new Date(today()),
            },
            select: { name: true, message: true },
            orderBy: { createdAt: 'desc' },
          })
        : null;
    const content = menu.content as {
      categories: { hours: Hours | null }[];
    };
    const now = brasiliaNow();
    return {
      ...content,
      // Timed categories (Happy Hour…) come with whether they're open right now
      categories: content.categories.map((c) => ({
        ...c,
        open: !c.hours || isOpen(c.hours, now),
      })),
      slug: menu.slug,
      title: menu.title,
      birthday,
    };
  }
}

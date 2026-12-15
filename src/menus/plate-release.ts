import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { env } from '../env';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';
import { today } from './menu.schema';

const HOUR = 60 * 60 * 1000;
/** Past reservations looked at by the sweep */
const LOOKBACK_DAYS = 7;

/**
 * Gives a plate back its old destination once it has no reservation from today on: when the last one is
 * deleted, and every hour for those whose day has passed (so it's back by the next morning).
 * ponytail: in-process timer, no scheduler dependency; plates whose day passed while the API was down
 * for over LOOKBACK_DAYS stay on the menu. Move to a cron/Vercel Schedule if the API runs on many instances.
 */
@Injectable()
export class PlateRelease
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer?: ReturnType<typeof setInterval>;
  private readonly logger = new Logger(PlateRelease.name);

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const run = () =>
      void this.sweep().catch((e: Error) =>
        this.logger.error(`Reservation sweep failed: ${e.name}: ${e.message}`),
      );
    run();
    this.timer = setInterval(run, HOUR);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Plates of reservations from the last days whose date has passed. */
  async sweep() {
    const start = new Date(today());
    const from = new Date(start.getTime() - LOOKBACK_DAYS * 24 * HOUR);
    const past = await this.prisma.menuReservation.findMany({
      where: { date: { gte: from, lt: start } },
      distinct: ['menuId', 'table'],
      select: { menuId: true, table: true },
    });
    for (const r of past) await this.release(r.menuId, r.table);
  }

  /**
   * Back to where the plate pointed, if nothing from today on holds it and nobody changed its link meanwhile.
   * `leaving`: a reservation about to be deleted (it no longer holds the plate, but may hold its original destination).
   */
  async release(
    menuId: string,
    table: string,
    leaving?: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const holding = await db.menuReservation.count({
      where: {
        menuId,
        table,
        date: { gte: new Date(today()) },
        ...(leaving && { id: { not: leaving } }),
      },
    });
    if (holding) return;
    // The first reservation saved the original destination (later ones copy it)
    const first = await db.menuReservation.findFirst({
      where: { menuId, table },
      orderBy: { createdAt: 'asc' },
      select: {
        previousLink: true,
        previousPageId: true,
        menu: { select: { slug: true } },
      },
    });
    if (!first) return;
    // The old page may have been deleted since: then the plate keeps just the old link
    const page =
      first.previousPageId &&
      (await db.page.findUnique({
        where: { id: first.previousPageId },
        select: { id: true },
      }));
    await db.plate.updateMany({
      where: {
        code: table,
        pageId: null,
        link: `${env.MENU_URL}/c/${first.menu.slug}?mesa=${table}`,
      },
      data: { link: first.previousLink, pageId: page ? page.id : null },
    });
  }
}

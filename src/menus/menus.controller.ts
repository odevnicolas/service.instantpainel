import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  ForbiddenException,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../common/auth';
import { Scope } from '../common/scope';
import { PerUser } from '../common/throttler';
import { email, ZodPipe } from '../common/zod';
import { env } from '../env';
import { GOOGLE_ONLY } from '../plates/plates.controller';
import { PlateRelease } from './plate-release';
import { Prisma } from '../generated/prisma/client';
import { RESERVED_SLUGS, RESERVED_SLUG_MESSAGE } from '../pages/page.schema';
import { PrismaService } from '../prisma.service';
import {
  menuSchema,
  reservationSchema,
  today,
  type MenuBody,
} from './menu.schema';

type Reservation = z.output<typeof reservationSchema>;
const accessSchema = z.object({ users: z.array(email).max(50) });

/** "Cardápios": the menus the user owns or that were shared with them, their hours and birthday reservations. */
@Controller('menus')
export class MenusController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: Scope,
    private readonly plates: PlateRelease,
  ) {}

  @Get()
  async list(@CurrentUser() me: AuthUser) {
    return this.prisma.menu.findMany({
      where: await this.scope.menus(me),
      select: { slug: true, title: true, owner: { select: { email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
  }

  @Get(':slug')
  async get(@CurrentUser() me: AuthUser, @Param('slug') slug: string) {
    const menu = await this.find(me, slug);
    return {
      ...(menu.content as object),
      slug: menu.slug,
      title: menu.title,
      version: menu.updatedAt.toISOString(),
    };
  }

  @Post()
  @PerUser(30)
  async create(
    @CurrentUser() me: AuthUser,
    @Body(new ZodPipe(menuSchema)) body: MenuBody,
  ) {
    if (RESERVED_SLUGS.has(body.slug))
      throw new BadRequestException(RESERVED_SLUG_MESSAGE);
    await this.unique(() =>
      this.prisma.menu.create({ data: { ...data(body), ownerId: me.id } }),
    );
    return body;
  }

  @Put(':slug')
  @PerUser(30)
  async update(
    @CurrentUser() me: AuthUser,
    @Param('slug') slug: string,
    @Body(new ZodPipe(menuSchema)) body: MenuBody,
    @Headers('if-match') version?: string,
  ) {
    const menu = await this.find(me, slug);
    if (body.slug !== menu.slug && RESERVED_SLUGS.has(body.slug))
      throw new BadRequestException(RESERVED_SLUG_MESSAGE);
    // The painel sends the whole menu: a tab opened before someone else saved would silently undo their changes
    if (version && version !== menu.updatedAt.toISOString())
      throw new ConflictException(
        'Alguém salvou este cardápio enquanto você editava. Recarregue a página para ver a versão atual.',
      );
    const saved = await this.unique(() =>
      this.prisma.menu.update({ where: { id: menu.id }, data: data(body) }),
    );
    return { ...body, version: saved.updatedAt.toISOString() };
  }

  @Delete(':slug')
  @HttpCode(204)
  async remove(@CurrentUser() me: AuthUser, @Param('slug') slug: string) {
    const menu = await this.find(me, slug);
    if (!(await this.scope.controls(me, menu.ownerId)))
      throw new ForbiddenException('Só o dono pode excluir o cardápio.');
    await this.prisma.menu.delete({ where: { id: menu.id } });
  }

  /** "Usuários com acesso": who besides the owner can open and edit the menu. */
  @Get(':slug/access')
  async access(@CurrentUser() me: AuthUser, @Param('slug') slug: string) {
    const menu = await this.find(me, slug);
    const rows = await this.prisma.menuAccess.findMany({
      where: { menuId: menu.id },
      select: { user: { select: { email: true } } },
    });
    return rows.map((a) => a.user.email);
  }

  /** Replaces the shared list; only the owner (or its manager/admin) may change it. */
  @Put(':slug/access')
  @PerUser(20)
  async share(
    @CurrentUser() me: AuthUser,
    @Param('slug') slug: string,
    @Body(new ZodPipe(accessSchema)) body: z.output<typeof accessSchema>,
  ) {
    const menu = await this.find(me, slug);
    if (!(await this.scope.controls(me, menu.ownerId)))
      throw new ForbiddenException('Só o dono pode alterar quem tem acesso.');
    const { ids, missing } = await this.scope.userIds(body.users);
    if (missing.length)
      throw this.scope.unknownEmails(
        me,
        missing,
        ' Crie o usuário antes de dar acesso.',
      );
    const users = ids.filter((id) => id !== menu.ownerId);
    await this.prisma.$transaction([
      this.prisma.menuAccess.deleteMany({ where: { menuId: menu.id } }),
      this.prisma.menuAccess.createMany({
        data: users.map((userId) => ({ menuId: menu.id, userId })),
      }),
    ]);
    return this.access(me, slug);
  }

  /** Today's and upcoming reservations (past ones are kept, not listed). */
  @Get(':slug/reservations')
  async reservations(@CurrentUser() me: AuthUser, @Param('slug') slug: string) {
    const menu = await this.find(me, slug);
    const items = await this.prisma.menuReservation.findMany({
      where: { menuId: menu.id, date: { gte: new Date(today()) } },
      orderBy: [{ date: 'asc' }, { table: 'asc' }],
      take: 500,
    });
    return items.map(toReservation);
  }

  @Post(':slug/reservations')
  async reserve(
    @CurrentUser() me: AuthUser,
    @Param('slug') slug: string,
    @Body(new ZodPipe(reservationSchema)) body: Reservation,
  ) {
    const menu = await this.find(me, slug);
    const code = body.table;
    // The plate must exist, be active and be one the operator can edit (same rule as "Editar produto")
    const plate = await this.prisma.plate.findFirst({
      where: { AND: [{ code }, await this.scope.plates(me)] },
      select: { batch: { select: { google: true } } },
    });
    if (!plate)
      throw new NotFoundException(
        `Plaquinha ${code} não encontrada (ou ainda não ativada, ou sem acesso).`,
      );
    if (plate.batch?.google) throw new BadRequestException(GOOGLE_ONLY);

    const link = `${env.MENU_URL}/c/${menu.slug}?mesa=${code}`;
    // One reservation at a time per plate (row lock): the destination saved for the way back must be the real one
    const r = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "Plate" WHERE code = ${code} FOR UPDATE`,
      );
      const current = await tx.plate.findUniqueOrThrow({
        where: { code },
        select: { link: true, pageId: true },
      });
      // Already taken over by an earlier reservation: keep the destination it saved, not our own link
      const earlier =
        current.link === link && !current.pageId
          ? await tx.menuReservation.findFirst({
              where: { table: code, menuId: menu.id },
              orderBy: { createdAt: 'asc' },
              select: { previousLink: true, previousPageId: true },
            })
          : undefined;
      const created = await tx.menuReservation.create({
        data: {
          ...body,
          date: new Date(body.date),
          menuId: menu.id,
          previousLink: earlier ? earlier.previousLink : current.link,
          previousPageId: earlier ? earlier.previousPageId : current.pageId,
        },
      });
      // A page wins over the link in /r/:code, so the plate is unlinked from it
      await tx.plate.update({
        where: { code },
        data: { link, pageId: null },
      });
      return created;
    });
    return toReservation(r);
  }

  @Delete(':slug/reservations/:id')
  @HttpCode(204)
  async unreserve(
    @CurrentUser() me: AuthUser,
    @Param('slug') slug: string,
    @Param('id') id: string,
  ) {
    const menu = await this.find(me, slug);
    const r = await this.prisma.menuReservation.findFirst({
      where: { id, menuId: menu.id },
    });
    if (!r) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "Plate" WHERE code = ${r.table} FOR UPDATE`,
      );
      // Last reservation of this plate: it goes back to where it pointed (read before the delete: this one may hold it)
      await this.plates.release(menu.id, r.table, r.id, tx);
      await tx.menuReservation.deleteMany({ where: { id: r.id } });
    });
  }

  private async find(me: AuthUser, slug: string) {
    const menu = await this.prisma.menu.findFirst({
      where: { AND: [{ slug }, await this.scope.menus(me)] },
    });
    if (!menu) throw new NotFoundException('Cardápio não encontrado.');
    return menu;
  }

  private async unique<T>(run: () => Promise<T>) {
    try {
      return await run();
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        throw new ConflictException(
          'Este link já está em uso por outro cardápio.',
        );
      throw e;
    }
  }
}

const data = ({ slug, title, ...content }: MenuBody) => ({
  slug,
  title,
  content,
});

const toReservation = (r: {
  id: string;
  table: string;
  date: Date;
  name: string;
  message: string;
}) => ({
  id: r.id,
  table: r.table,
  date: r.date.toISOString().slice(0, 10),
  name: r.name,
  message: r.message,
});

import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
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
import { ZodPipe } from '../common/zod';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';
import {
  menuSchema,
  reservationSchema,
  today,
  type MenuBody,
} from './menu.schema';

type Reservation = z.output<typeof reservationSchema>;

/** "Cardápios": the owner's menus (no sharing yet), their hours and birthday reservations. */
@Controller('menus')
export class MenusController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: Scope,
  ) {}

  @Get()
  async list(@CurrentUser() me: AuthUser) {
    const owners = await this.scope.owners(me);
    return this.prisma.menu.findMany({
      where: owners ? { ownerId: { in: owners } } : {},
      select: { slug: true, title: true, owner: { select: { email: true } } },
      orderBy: { createdAt: 'desc' },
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
  async create(
    @CurrentUser() me: AuthUser,
    @Body(new ZodPipe(menuSchema)) body: MenuBody,
  ) {
    await this.unique(() =>
      this.prisma.menu.create({ data: { ...data(body), ownerId: me.id } }),
    );
    return body;
  }

  @Put(':slug')
  async update(
    @CurrentUser() me: AuthUser,
    @Param('slug') slug: string,
    @Body(new ZodPipe(menuSchema)) body: MenuBody,
    @Headers('if-match') version?: string,
  ) {
    const menu = await this.find(me, slug);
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
    await this.prisma.menu.delete({ where: { id: menu.id } });
  }

  /** Today's and upcoming reservations (past ones are kept, not listed). */
  @Get(':slug/reservations')
  async reservations(@CurrentUser() me: AuthUser, @Param('slug') slug: string) {
    const menu = await this.find(me, slug);
    const items = await this.prisma.menuReservation.findMany({
      where: { menuId: menu.id, date: { gte: new Date(today()) } },
      orderBy: [{ date: 'asc' }, { table: 'asc' }],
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
    const r = await this.prisma.menuReservation.create({
      data: { ...body, date: new Date(body.date), menuId: menu.id },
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
    await this.prisma.menuReservation.deleteMany({
      where: { id, menuId: menu.id },
    });
  }

  private async find(me: AuthUser, slug: string) {
    const owners = await this.scope.owners(me);
    const menu = await this.prisma.menu.findFirst({
      where: { slug, ...(owners && { ownerId: { in: owners } }) },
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
}) => ({ ...r, date: r.date.toISOString().slice(0, 10) });

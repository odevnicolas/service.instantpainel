import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma.service';

/** How long a "Relacionar usuário existente" request waits for the user's answer. */
export const LINK_REQUEST_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

/** What a reseller always gets back: the same whether the e-mail exists, is free, managed or not a client. */
export const LINK_REQUESTED = {
  requested: true,
  message:
    'Se o e-mail corresponder a uma conta elegível, a solicitação de vínculo foi enviada para aprovação do usuário.',
} as const;

const NOT_PENDING = 'Solicitação não encontrada, já respondida ou expirada.';

type Db = Pick<PrismaService, 'user' | 'linkRequest' | '$transaction'>;

/** Whether `target` may be asked for consent by a reseller: a free client outside production. */
export const eligibleForRequest = (
  requesterId: string,
  target: {
    id: string;
    role: string;
    erpRole: string | null;
    managerId: string | null;
  } | null,
) =>
  Boolean(
    target &&
    target.id !== requesterId &&
    target.role === 'CLIENT' &&
    !target.erpRole &&
    !target.managerId,
  );

/**
 * Consent flow of "Relacionar usuário existente" for resellers (BE-02): the reseller asks, the user approves in
 * "Minha conta". Only then does the reseller manage (and may impersonate) the user.
 */
@Injectable()
export class LinkRequestsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Overridable in tests. */
  now = () => new Date();
  protected get db(): Db {
    return this.prisma;
  }

  /**
   * Creates (or renews for 7 more days) a PENDING request from `requester` to the user with `email`, when eligible.
   * Returns the request id, or undefined when nothing was asked (the caller answers the same either way).
   */
  async request(requester: AuthUser, email: string) {
    const target = await this.db.user.findUnique({
      where: { email },
      select: { id: true, role: true, erpRole: true, managerId: true },
    });
    if (!target || !eligibleForRequest(requester.id, target)) return undefined;
    const expiresAt = new Date(this.now().getTime() + LINK_REQUEST_DAYS * DAY);
    const renew = () =>
      this.db.linkRequest.updateMany({
        where: {
          requesterId: requester.id,
          targetId: target.id,
          status: 'PENDING',
        },
        data: { expiresAt },
      });
    if ((await renew()).count) return target.id;
    try {
      await this.db.linkRequest.create({
        data: { requesterId: requester.id, targetId: target.id, expiresAt },
      });
    } catch (e) {
      // A concurrent request won the partial unique index: renew that one
      if (
        !(e instanceof Prisma.PrismaClientKnownRequestError) ||
        e.code !== 'P2002'
      )
        throw e;
      await renew();
    }
    return target.id;
  }

  /** Pending, unexpired requests addressed to `me` ("Solicitações de gerenciamento"). */
  async incoming(me: AuthUser) {
    const items = await this.db.linkRequest.findMany({
      where: {
        targetId: me.id,
        status: 'PENDING',
        expiresAt: { gt: this.now() },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        createdAt: true,
        expiresAt: true,
        requester: { select: { id: true, name: true, email: true } },
      },
    });
    return { items };
  }

  /** Pending, unexpired requests `me` sent. */
  async outgoing(me: AuthUser) {
    const items = await this.db.linkRequest.findMany({
      where: {
        requesterId: me.id,
        status: 'PENDING',
        expiresAt: { gt: this.now() },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        createdAt: true,
        expiresAt: true,
        target: { select: { id: true, name: true, email: true } },
      },
    });
    return { items };
  }

  /**
   * The user approves: in one transaction the request must still be theirs, pending and unexpired, they must still be
   * a free client, and the requester an active reseller/admin. Then the requester becomes the manager, and every
   * other pending request to the user is canceled. Returns the requester id.
   */
  async accept(me: AuthUser, id: string) {
    if (me.impersonatorId)
      throw new ForbiddenException(
        'Só o próprio usuário pode aprovar um vínculo.',
      );
    const now = this.now();
    return this.db.$transaction(async (tx) => {
      const request = await tx.linkRequest.findFirst({
        where: { id, targetId: me.id },
        select: {
          status: true,
          expiresAt: true,
          requesterId: true,
          requester: { select: { role: true, status: true } },
        },
      });
      if (!request || request.status !== 'PENDING' || request.expiresAt <= now)
        throw new NotFoundException(NOT_PENDING);
      const { requester } = request;
      if (
        requester.status !== 'ACTIVE' ||
        (requester.role !== 'RESELLER' && requester.role !== 'ADMIN')
      )
        throw new ConflictException(
          'Quem pediu o vínculo não pode mais gerenciar usuários.',
        );
      // Guarded in the same statement: still a free client outside production
      const linked = await tx.user.updateMany({
        where: { id: me.id, role: 'CLIENT', erpRole: null, managerId: null },
        data: { managerId: request.requesterId },
      });
      if (!linked.count)
        throw new ConflictException(
          'Sua conta já é gerenciada por alguém ou não pode ser vinculada.',
        );
      const accepted = await tx.linkRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'ACCEPTED', respondedAt: now },
      });
      if (!accepted.count) throw new NotFoundException(NOT_PENDING);
      await tx.linkRequest.updateMany({
        where: { targetId: me.id, status: 'PENDING', id: { not: id } },
        data: { status: 'CANCELED', respondedAt: now },
      });
      return request.requesterId;
    });
  }

  /** The user declines. */
  async reject(me: AuthUser, id: string) {
    if (me.impersonatorId)
      throw new ForbiddenException(
        'Só o próprio usuário pode recusar um vínculo.',
      );
    const { count } = await this.db.linkRequest.updateMany({
      where: { id, targetId: me.id, status: 'PENDING' },
      data: { status: 'REJECTED', respondedAt: this.now() },
    });
    if (!count) throw new NotFoundException(NOT_PENDING);
  }

  /** The requester withdraws a pending request. */
  async cancel(me: AuthUser, id: string) {
    const { count } = await this.db.linkRequest.updateMany({
      where: { id, requesterId: me.id, status: 'PENDING' },
      data: { status: 'CANCELED', respondedAt: this.now() },
    });
    if (!count) throw new NotFoundException(NOT_PENDING);
  }
}

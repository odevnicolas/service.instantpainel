import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, type AuthUser } from '../common/auth';
import { PerUser, RequestIp } from '../common/throttler';
import { LinkRequestsService } from './link-requests.service';

/** "Minha conta" → "Solicitações de gerenciamento": who asked to manage this account, approve or decline. */
@Controller('me/link-requests')
export class MeLinkRequestsController {
  constructor(
    private readonly linkRequests: LinkRequestsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@CurrentUser() me: AuthUser) {
    return this.linkRequests.incoming(me);
  }

  @Post(':id/accept')
  @HttpCode(200)
  @PerUser(20)
  async accept(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @RequestIp() ip: string | null,
  ) {
    const requesterId = await this.linkRequests.accept(me, id);
    await this.audit.record({
      action: 'USER_LINK_ACCEPT',
      actor: me,
      targetType: 'LinkRequest',
      targetId: id,
      ip,
      meta: { managerId: requesterId },
    });
    return { ok: true };
  }

  @Post(':id/reject')
  @HttpCode(200)
  @PerUser(20)
  async reject(
    @CurrentUser() me: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @RequestIp() ip: string | null,
  ) {
    await this.linkRequests.reject(me, id);
    await this.audit.record({
      action: 'USER_LINK_REJECT',
      actor: me,
      targetType: 'LinkRequest',
      targetId: id,
      ip,
    });
    return { ok: true };
  }
}

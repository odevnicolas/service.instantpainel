import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { Prisma } from '../generated/prisma/client';

type Mapped = { status: number; message: string };

/** Known Prisma error codes → the HTTP answer a client can act on. */
export function mapPrismaError(code: string): Mapped {
  switch (code) {
    case 'P2025': // record to update/delete vanished (deleted meanwhile)
      return {
        status: HttpStatus.NOT_FOUND,
        message: 'Registro não encontrado.',
      };
    case 'P2002':
      return {
        status: HttpStatus.CONFLICT,
        message: 'Este registro já existe.',
      };
    case 'P2003':
      return {
        status: HttpStatus.BAD_REQUEST,
        message: 'Referência inválida: o item relacionado não existe.',
      };
    case 'P2023':
      return { status: HttpStatus.BAD_REQUEST, message: 'Dados inválidos.' };
    default:
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Internal server error',
      };
  }
}

/**
 * Prisma errors the controllers didn't turn into a message themselves. Answers without internals, and logs only
 * the error code and model: Prisma messages can echo the query arguments (e-mails, password hashes).
 */
@Catch(
  Prisma.PrismaClientKnownRequestError,
  Prisma.PrismaClientValidationError,
  Prisma.PrismaClientUnknownRequestError,
  Prisma.PrismaClientInitializationError,
  Prisma.PrismaClientRustPanicError,
)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Prisma');

  catch(e: Error, host: ArgumentsHost) {
    const known = e instanceof Prisma.PrismaClientKnownRequestError;
    const { status, message } = known
      ? mapPrismaError(e.code)
      : mapPrismaError('');
    const model = known ? (e.meta?.modelName as string | undefined) : undefined;
    const log = `${e.name}${known ? ` ${e.code}` : ''}${model ? ` on ${model}` : ''}`;
    if (status >= 500) this.logger.error(log);
    else this.logger.warn(log);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(status)
      .json({ statusCode: status, message });
  }
}

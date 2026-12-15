import type { ArgumentsHost } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import {
  PrismaExceptionFilter,
  mapPrismaError,
} from './prisma-exception.filter';

function host() {
  const res = { statusCode: 0, body: undefined } as {
    statusCode: number;
    body: unknown;
    status: (code: number) => typeof res;
    json: (body: unknown) => typeof res;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  const h = {
    switchToHttp: () => ({ getResponse: () => res }),
  } as unknown as ArgumentsHost;
  return { h, res };
}

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(
    `Invalid call: user.update({ data: { passwordHash: "$2b$12$secret" } }) failed`,
    { code, clientVersion: 'test', meta },
  );

describe('mapPrismaError', () => {
  it('maps the codes a client can act on', () => {
    expect(mapPrismaError('P2025').status).toBe(404);
    expect(mapPrismaError('P2002').status).toBe(409);
    expect(mapPrismaError('P2003').status).toBe(400);
    expect(mapPrismaError('P2023').status).toBe(400);
    expect(mapPrismaError('P1001').status).toBe(500);
  });
});

describe('PrismaExceptionFilter', () => {
  const filter = new PrismaExceptionFilter();
  // Silence the filter's own logs in the test output
  beforeAll(() => {
    jest.spyOn(filter['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);
  });

  it('answers a vanished record with 404 and no internals', () => {
    const { h, res } = host();
    filter.catch(known('P2025', { modelName: 'User' }), h);
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(
      /passwordHash|secret|user\.update/,
    );
  });

  it('never leaks the message of unknown or validation errors', () => {
    const { h, res } = host();
    filter.catch(
      new Prisma.PrismaClientValidationError(
        'Argument `email`: "victim@x.com" is invalid',
        { clientVersion: 'test' },
      ),
      h,
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
  });

  it('logs only the error code and model', () => {
    const f = new PrismaExceptionFilter();
    const warn = jest
      .spyOn(f['logger'], 'warn')
      .mockImplementation(() => undefined);
    f.catch(known('P2002', { modelName: 'Page' }), host().h);
    expect(warn).toHaveBeenCalledWith(
      'PrismaClientKnownRequestError P2002 on Page',
    );
  });
});

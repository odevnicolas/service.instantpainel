import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { setupApp } from './app.setup';
import { env, envWarnings } from './env';

async function bootstrap() {
  const logger = new Logger('Env');
  for (const warning of envWarnings()) logger.warn(warning);
  const app = setupApp(
    await NestFactory.create<NestExpressApplication>(AppModule),
  );
  await app.listen(env.PORT);
}
void bootstrap();

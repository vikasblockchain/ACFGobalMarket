import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import compression from 'compression';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  // gzip/brotli for responses over 1 KB: chart history shrinks to about a fifth. Behind a reverse proxy
  // that already compresses (nginx, a CDN), this is harmless: the proxy passes it through.
  app.use(compression({ threshold: 1024 }));
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  new Logger('Bootstrap').log(`API listening on :${port}`);
}
await bootstrap();

import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { APP_CONFIG, type AppConfig } from './config/config';

/** zajednička podešavanja HTTP aplikacije (main.ts i integracioni testovi) */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  // iza nginx-a: jedan proxy hop, pa je req.ip pravi ip klijenta
  (app as NestExpressApplication).set('trust proxy', 1);
  // CORS samo za izričito navedene origin-e (frontend na drugom domenu); inače isti origin
  const { allowedOrigins } = app.get<AppConfig>(APP_CONFIG);
  if (allowedOrigins.length > 0) {
    app.enableCors({ origin: allowedOrigins, credentials: true });
  }
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}

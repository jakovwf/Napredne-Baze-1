import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { APP_CONFIG, type AppConfig } from './config/config';

/** zajednička podešavanja HTTP aplikacije (main.ts i integracioni testovi) */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  const { allowedOrigins, trustProxy } = app.get<AppConfig>(APP_CONFIG);
  // TRUST_PROXY = broj proxy-ja ispred api-ja (nginx = 1, Cloudflare Tunnel + nginx = 2).
  // req.ip je adresa n-te stavke X-Forwarded-For zdesna, pa ono što klijent sam upiše levo
  // od toga nema uticaja; 0 = zaglavlje se ignoriše, req.ip je adresa TCP konekcije
  (app as NestExpressApplication).set('trust proxy', trustProxy);
  // CORS samo za izričito navedene origin-e (frontend na drugom domenu); inače isti origin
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

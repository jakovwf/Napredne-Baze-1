import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { CanvasService } from './canvas/canvas';
import { ChatStore } from './chat/chat.store';
import { ZonesStore } from './zones/zones.store';
import { AuthStore } from './core/auth/auth.store';
import { credentialsInterceptor } from './core/http/credentials-interceptor';
import { SocketService } from './core/socket/socket';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideHttpClient(withInterceptors([credentialsInterceptor])),
    provideAppInitializer(async () => {
      const auth = inject(AuthStore);
      const canvas = inject(CanvasService);
      const socket = inject(SocketService);
      const chat = inject(ChatStore);
      const zones = inject(ZonesStore);
      await auth.init();
      canvas.start();
      chat.start();
      zones.start();
      socket.connect();
    }),
  ],
};

import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { PRESENCE_HEARTBEAT_MS } from '@pixelboard/shared';
import { MatButton } from '@angular/material/button';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatToolbar } from '@angular/material/toolbar';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { CooldownStore } from './canvas/cooldown.store';
import { AuthStore } from './core/auth/auth.store';
import { OnlineCount } from './core/presence/online-count/online-count';
import { SocketService } from './core/socket/socket';
import { WalletStore } from './wallet/wallet.store';

@Component({
  selector: 'app-root',
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    MatToolbar,
    MatButton,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    OnlineCount,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly auth = inject(AuthStore);
  protected readonly socket = inject(SocketService);
  private readonly cooldown = inject(CooldownStore);
  private readonly router = inject(Router);
  protected readonly wallet = inject(WalletStore);

  constructor() {
    effect(() => {
      this.auth.user();
      this.wallet.clear();
      if (this.auth.status() === 'authenticated' && this.socket.status() === 'ready') {
        void this.wallet.load();
      }
    });

    effect(() => {
      this.auth.user();
      this.cooldown.clear();
    });

    effect((onCleanup) => {
      if (this.auth.status() !== 'authenticated' || !this.socket.connected()) return;
      this.socket.heartbeat();
      const id = setInterval(() => this.socket.heartbeat(), PRESENCE_HEARTBEAT_MS);
      onCleanup(() => clearInterval(id));
    });
  }

  protected async logout(): Promise<void> {
    await this.auth.logout();
    await this.router.navigateByUrl('/');
  }
}

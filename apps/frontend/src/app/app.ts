import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { PRESENCE_HEARTBEAT_MS } from '@pixelboard/shared';
import { MatButton } from '@angular/material/button';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatToolbar } from '@angular/material/toolbar';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { CooldownStore } from './canvas/cooldown.store';
import { AuthStore } from './core/auth/auth.store';
import { OnlineCount } from './core/presence/online-count/online-count';
import { SocketService } from './core/socket/socket';
import { WalletStore } from './market/wallet.store';

@Component({
  selector: 'app-root',
  imports: [
    RouterOutlet,
    RouterLink,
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
    // krediti pripadaju korisniku: pri promeni identiteta se brišu, a prijavljenom se
    // učitavaju (i ponovo posle oporavka platna)
    effect(() => {
      this.auth.user();
      this.wallet.clear();
      if (this.auth.status() === 'authenticated' && this.socket.status() === 'ready') {
        void this.wallet.load();
      }
    });

    // cooldown pripada korisniku: pri promeni identiteta (prijava, odjava) se briše
    effect(() => {
      this.auth.user();
      this.cooldown.clear();
    });

    // online status: prijavljen i povezan korisnik se javlja odmah i na svakih 15 s;
    // posle prijave socket se ponovo povezuje, pa se heartbeat šalje sa novim identitetom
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

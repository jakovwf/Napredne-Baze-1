import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { AuthStore } from '../../core/auth/auth.store';
import { ZonePanel } from '../../zones/zone-panel/zone-panel';
import { CooldownBadge } from '../cooldown-badge/cooldown-badge';
import { Palette } from '../palette/palette';

@Component({
  selector: 'app-side-panel',
  imports: [MatButton, RouterLink, Palette, CooldownBadge, ZonePanel],
  templateUrl: './side-panel.html',
  styleUrl: './side-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.collapsed]': 'collapsed()' },
})
export class SidePanel {
  protected readonly auth = inject(AuthStore);

  readonly colors = input.required<readonly string[]>();
  readonly selectedColor = input.required<number>();
  readonly infoMode = input(false);
  readonly disabled = input(false);
  readonly colorSelect = output<number>();
  readonly infoToggle = output<void>();

  protected readonly collapsed = signal(false);
}

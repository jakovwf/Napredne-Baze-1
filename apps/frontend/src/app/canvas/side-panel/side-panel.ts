import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { AuthStore } from '../../core/auth/auth.store';
import { ZonePanel } from '../../zones/zone-panel/zone-panel';
import { CooldownBadge } from '../cooldown-badge/cooldown-badge';
import { Palette } from '../palette/palette';
import { ViewPanel } from '../view-panel/view-panel';

export type CanvasMode = 'paint' | 'view';

@Component({
  selector: 'app-side-panel',
  imports: [MatButton, RouterLink, Palette, CooldownBadge, ZonePanel, ViewPanel],
  templateUrl: './side-panel.html',
  styleUrl: './side-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.collapsed]': 'collapsed()' },
})
export class SidePanel {
  protected readonly auth = inject(AuthStore);

  readonly mode = model.required<CanvasMode>();
  readonly heatmapOn = model.required<boolean>();
  readonly zonesOn = model.required<boolean>();
  readonly colors = input.required<readonly string[]>();
  readonly selectedColor = input.required<number>();
  readonly infoMode = input(false);
  readonly disabled = input(false);
  readonly colorSelect = output<number>();
  readonly infoToggle = output<void>();

  protected readonly collapsed = signal(false);
}

import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatProgressBar } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { PALETTE } from '@pixelboard/shared';
import { paletteToUint32 } from '../../canvas/canvas-logic';
import { REPLAY_SPEEDS, type ReplaySpeed } from '../../replay/replay-logic';
import { ReplayStore } from '../../replay/replay.store';

/** replay crteža kroz vreme; posebno platno samo za gledanje (bez bojenja i bez socketa) */
@Component({
  selector: 'app-replay-page',
  imports: [DatePipe, MatButton, MatButtonToggle, MatButtonToggleGroup, MatProgressBar, RouterLink],
  templateUrl: './replay-page.html',
  styleUrl: './replay-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReplayPage implements OnDestroy {
  protected readonly store = inject(ReplayStore);
  protected readonly speeds = REPLAY_SPEEDS;
  private readonly canvasEl = viewChild<ElementRef<HTMLCanvasElement>>('canvas');

  private readonly colors = paletteToUint32(PALETTE);
  private image?: ImageData;
  private raf = 0;
  private lastTs = 0;

  constructor() {
    void this.store.init();

    // iscrtavanje celog bafera kad se pikseli promene (300×300 je jeftino)
    effect(() => {
      this.store.frame();
      this.draw();
    });

    afterNextRender(() => {
      const loop = (ts: number) => {
        const dt = this.lastTs ? ts - this.lastTs : 0;
        this.lastTs = ts;
        // posle pauze tab-a (pozadina) ne preskače unapred više od 250 ms
        this.store.tick(Math.min(dt, 250));
        this.raf = requestAnimationFrame(loop);
      };
      this.raf = requestAnimationFrame(loop);
    });
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    this.store.pause();
  }

  protected toggle(): void {
    if (this.store.playing()) this.store.pause();
    else this.store.play();
  }

  protected setSpeed(speed: ReplaySpeed): void {
    this.store.setSpeed(speed);
  }

  /** premotavanje tek kad korisnik pusti klizač (change), ne pri svakom pomeranju */
  protected onSeek(event: Event): void {
    void this.store.seek(Number((event.target as HTMLInputElement).value));
  }

  private draw(): void {
    const player = this.store.player();
    const canvas = this.canvasEl()?.nativeElement;
    const ctx = canvas?.getContext('2d');
    if (!player || !canvas || !ctx) return;
    if (!this.image || this.image.width !== player.width || this.image.height !== player.height) {
      canvas.width = player.width;
      canvas.height = player.height;
      this.image = ctx.createImageData(player.width, player.height);
    }
    const out = new Uint32Array(this.image.data.buffer);
    const px = player.pixels;
    for (let i = 0; i < px.length; i++) out[i] = this.colors[px[i]] ?? 0;
    ctx.putImageData(this.image, 0, 0);
  }
}

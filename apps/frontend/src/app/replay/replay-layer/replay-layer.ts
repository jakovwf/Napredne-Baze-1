import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { PALETTE } from '@pixelboard/shared';
import { paletteToUint32 } from '../../canvas/canvas-logic';
import { ReplayStore } from '../replay.store';

const MAX_STEP_MS = 250;

@Component({
  selector: 'app-replay-layer',
  templateUrl: './replay-layer.html',
  styleUrl: './replay-layer.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReplayLayer {
  private readonly store = inject(ReplayStore);
  private readonly canvasEl = viewChild<ElementRef<HTMLCanvasElement>>('frame');

  private readonly colors = paletteToUint32(PALETTE);
  private image?: ImageData;
  private raf = 0;
  private lastTs = 0;

  constructor() {
    effect(() => {
      this.store.frame();
      this.draw();
    });

    afterNextRender(() => {
      const loop = (ts: number) => {
        const dt = this.lastTs ? ts - this.lastTs : 0;
        this.lastTs = ts;
        this.store.tick(Math.min(dt, MAX_STEP_MS));
        this.raf = requestAnimationFrame(loop);
      };
      this.raf = requestAnimationFrame(loop);
    });

    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.raf));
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

import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { PALETTE, type HeatmapResponse } from '@pixelboard/shared';
import { paletteToUint32 } from '../../canvas/canvas-logic';
import { StatsApi } from '../stats-api';
import { heatColor, heatGradientCss, normalizeHeatmap } from '../heatmap-logic';

/** heatmap preko trenutnog platna: platno prigušeno, ćelije u skali od hladne ka toploj */
@Component({
  selector: 'app-heatmap-view',
  templateUrl: './heatmap-view.html',
  styleUrl: './heatmap-view.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeatmapView {
  readonly heatmap = input.required<HeatmapResponse>();

  private readonly api = inject(StatsApi);
  private readonly canvasEl = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly base = signal<{ data: Uint8Array; width: number; height: number } | null>(null);
  protected readonly gradient = heatGradientCss();
  /** ćelija ispod kursora */
  protected readonly hovered = signal<{ x: number; y: number; moves: number } | null>(null);

  constructor() {
    void this.api.canvas().then((c) => this.base.set(c));
    effect(() => this.draw(this.heatmap(), this.base()));
  }

  protected onMove(event: MouseEvent): void {
    const h = this.heatmap();
    const el = event.currentTarget as HTMLCanvasElement;
    const rect = el.getBoundingClientRect();
    const cx = Math.floor(((event.clientX - rect.left) / rect.width) * h.cols);
    const cy = Math.floor(((event.clientY - rect.top) / rect.height) * h.rows);
    if (cx < 0 || cy < 0 || cx >= h.cols || cy >= h.rows) {
      this.hovered.set(null);
      return;
    }
    this.hovered.set({ x: cx * h.cellSize, y: cy * h.cellSize, moves: h.cells[cy * h.cols + cx] });
  }

  private draw(
    h: HeatmapResponse,
    base: { data: Uint8Array; width: number; height: number } | null,
  ): void {
    const canvas = this.canvasEl()?.nativeElement;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const width = base?.width ?? h.cols * h.cellSize;
    const height = base?.height ?? h.rows * h.cellSize;
    canvas.width = width;
    canvas.height = height;

    // podloga: platno, pa taman sloj da se boje heatmape izdvoje
    ctx.fillStyle = '#1b1c20';
    ctx.fillRect(0, 0, width, height);
    if (base && base.data.length === width * height) {
      const img = ctx.createImageData(width, height);
      const out = new Uint32Array(img.data.buffer);
      const colors = paletteToUint32(PALETTE);
      for (let i = 0; i < base.data.length; i++) out[i] = colors[base.data[i]] ?? 0;
      ctx.putImageData(img, 0, 0);
      ctx.fillStyle = 'rgba(18, 19, 22, 0.6)';
      ctx.fillRect(0, 0, width, height);
    }

    const norm = normalizeHeatmap(h.cells, h.max);
    for (let cy = 0; cy < h.rows; cy++) {
      for (let cx = 0; cx < h.cols; cx++) {
        const t = norm[cy * h.cols + cx];
        if (h.cells[cy * h.cols + cx] === 0) continue; // bez poteza: vidi se platno
        const [r, g, b] = heatColor(t);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.8)`;
        ctx.fillRect(cx * h.cellSize, cy * h.cellSize, h.cellSize, h.cellSize);
      }
    }
  }
}

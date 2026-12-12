import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { HEATMAP_CELL_SIZE, heatmapCells } from '@pixelboard/shared';
import { CanvasService } from '../../canvas/canvas';
import { heatColor, normalizeHeatmap } from '../heatmap-logic';
import { StatsStore } from '../stats.store';

const REFRESH_MS = 10_000;

@Component({
  selector: 'app-heatmap-layer',
  templateUrl: './heatmap-layer.html',
  styleUrl: './heatmap-layer.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeatmapLayer {
  private readonly stats = inject(StatsStore);
  private readonly canvas = inject(CanvasService);
  private readonly canvasEl = viewChild<ElementRef<HTMLCanvasElement>>('grid');

  protected readonly grid = computed(() => {
    const size = this.canvas.size();
    return size ? { cols: heatmapCells(size.width), rows: heatmapCells(size.height) } : null;
  });
  protected readonly cellSize = HEATMAP_CELL_SIZE;

  constructor() {
    const load = () => void this.stats.loadHeatmap();
    load();
    const id = setInterval(load, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(id));

    effect(() => this.draw());
  }

  private draw(): void {
    const heatmap = this.stats.heatmap();
    const grid = this.grid();
    const el = this.canvasEl()?.nativeElement;
    const ctx = el?.getContext('2d');
    if (!heatmap || !grid || !el || !ctx) return;
    if (heatmap.cols !== grid.cols || heatmap.rows !== grid.rows) return;
    el.width = grid.cols;
    el.height = grid.rows;
    const image = ctx.createImageData(grid.cols, grid.rows);
    normalizeHeatmap(heatmap.cells, heatmap.max).forEach((t, i) => {
      if (heatmap.cells[i] === 0) return;
      image.data.set([...heatColor(t), 255], i * 4);
    });
    ctx.putImageData(image, 0, 0);
  }
}

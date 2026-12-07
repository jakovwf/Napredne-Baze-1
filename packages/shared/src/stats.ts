/** najveći opseg za GET /api/stats/activity */
export const STATS_ACTIVITY_MAX_RANGE_MS = 7 * 24 * 3_600_000;
export const STATS_ACTIVITY_DEFAULT_RANGE_MS = 24 * 3_600_000;

/** mreža heatmape: cells[cy * cols + cx] je broj poteza u ćeliji cellSize×cellSize */
export interface HeatmapResponse {
  cellSize: number;
  cols: number;
  rows: number;
  cells: number[];
  max: number;
}

export interface ActivityResponse {
  from: number;
  to: number;
  /** jedan red po satu u opsegu (početak sata u ms, UTC), 0 za sate bez poteza */
  hours: { hour: number; moves: number }[];
}

export interface ColorUsageResponse {
  /** YYYY-MM-DD (UTC) */
  day: string;
  /** uses[boja] je broj poteza tom bojom; dužina je broj boja u paleti */
  uses: number[];
}

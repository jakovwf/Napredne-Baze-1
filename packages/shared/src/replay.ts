/** najveći broj poteza na jednoj stranici GET /api/replay/moves */
export const REPLAY_MOVES_MAX_LIMIT = 5000;
export const REPLAY_MOVES_DEFAULT_LIMIT = 2000;

/** opseg za koji postoje podaci za replay (ms); null kad podataka nema */
export interface ReplayRange {
  from: number | null;
  to: number | null;
}

/** kompaktan potez: [vreme ms, x, y, boja] */
export type ReplayMove = [number, number, number, number];

export interface ReplayMovesPage {
  moves: ReplayMove[];
  /** kursor za sledeću stranicu; null kad su pročitani svi potezi do sada */
  nextCursor: string | null;
}

/** zaglavlja odgovora GET /api/replay/snapshot (telo je platno, 1 bajt po pikselu) */
export const REPLAY_HEADERS = {
  /** vreme snapshot-a u ms; 0 za praznu početnu sliku */
  snapshotAt: "X-Snapshot-At",
  /** kursor za /replay/moves: prvi potez posle snapshot-a */
  cursor: "X-Replay-Cursor",
} as const;

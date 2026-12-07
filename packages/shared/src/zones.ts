/** zone: zaključavanje pravougaonika platna na ograničeno vreme; isti fajl koriste front i bek */

/** dozvoljena trajanja zone u minutima */
export const ZONE_DURATIONS_MIN = [1, 5, 10] as const;
export type ZoneDurationMinutes = (typeof ZONE_DURATIONS_MIN)[number];

/** podrazumevana ograničenja (bek ih čita iz env-a, klijent dobija maxArea kroz /api/canvas/config) */
export const ZONE_MAX_AREA_DEFAULT = 2500;
export const ZONE_MAX_PER_USER_DEFAULT = 1;
export const ZONE_MAX_ACTIVE_DEFAULT = 20;

/** aktivna zona; koordinate su uključive, vremena su epoch ms */
export interface Zone {
  id: string;
  ownerId: string;
  ownerName: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  lockedAt: number;
  expiresAt: number;
}

export type ZoneLockError =
  | "NOT_READY"
  | "INVALID_COORDS"
  | "TOO_LARGE"
  | "OVERLAP"
  | "USER_LIMIT"
  | "TOTAL_LIMIT";

export type ZoneUnlockError = "NOT_FOUND" | "NOT_OWNER";

export interface LockZoneRequest {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  durationMinutes: ZoneDurationMinutes;
}

/** telo greške za POST /api/zones i DELETE /api/zones/:id */
export interface ZoneErrorBody {
  statusCode: number;
  code: ZoneLockError | ZoneUnlockError;
  message: string;
}

/** stavka istorije zona; releasedAt i releaseReason su null dok zona traje */
export interface ZoneHistoryItem extends Zone {
  releasedAt: number | null;
  releaseReason: ZoneReleaseReason | null;
}

export interface ZoneHistoryPage {
  items: ZoneHistoryItem[];
  /** za sledeću stranicu (`?cursor=`); null kad nema više */
  nextCursor: string | null;
}

/** "manual" je vlasnik, "admin" je admin koji otključava tuđu zonu */
export type ZoneReleaseReason = "manual" | "expired" | "admin";

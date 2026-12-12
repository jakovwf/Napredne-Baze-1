export const ZONE_DURATIONS_MIN = [1, 5, 10] as const;
export type ZoneDurationMinutes = (typeof ZONE_DURATIONS_MIN)[number];

export const ZONE_MAX_AREA_DEFAULT = 2500;
export const ZONE_MAX_PER_USER_DEFAULT = 1;
export const ZONE_MAX_ACTIVE_DEFAULT = 20;

export const ZONE_PIXELS_PER_CREDIT = 10;

export function zoneCost(area: number, minutes: number): number {
  return Math.ceil(area / ZONE_PIXELS_PER_CREDIT) * minutes;
}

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
  | "TOTAL_LIMIT"
  | "NO_CREDITS";

export type ZoneUnlockError = "NOT_FOUND" | "NOT_OWNER";

export type ZoneExtendError =
  | "NOT_READY"
  | "NOT_FOUND"
  | "NOT_OWNER"
  | "NO_CREDITS";

export interface ExtendZoneRequest {
  durationMinutes: ZoneDurationMinutes;
}

export interface LockZoneRequest {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  durationMinutes: ZoneDurationMinutes;
}

export interface LockZoneResponse {
  zone: Zone;
  balance: number | null;
}

export interface ZoneErrorBody {
  statusCode: number;
  code: ZoneLockError | ZoneUnlockError;
  message: string;
}

export interface ZoneHistoryItem extends Zone {
  releasedAt: number | null;
  releaseReason: ZoneReleaseReason | null;
}

export interface ZoneHistoryPage {
  items: ZoneHistoryItem[];
  nextCursor: string | null;
}

export type ZoneReleaseReason = "manual" | "expired" | "admin";

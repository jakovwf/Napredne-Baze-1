import type { Zone, ZoneReleaseReason } from "./zones";

export type CanvasStatus = "ready" | "recovering";

export interface PixelPlacePayload {
  x: number;
  y: number;
  color: number;
}

export type PixelPlaceError =
  | "UNAUTHORIZED"
  | "INVALID_PAYLOAD"
  | "INVALID_COORDS"
  | "INVALID_COLOR"
  | "NOT_READY"
  | "COOLDOWN"
  | "ZONE_LOCKED";

export type PixelPlaceAck =
  | { ok: true; cooldownMs: number; balance?: number }
  | {
      ok: false;
      error: PixelPlaceError;
      retryInMs?: number;
      lockId?: string;
    };

export interface PixelBatchPayload {
  v: number[];
  p: [number, number, number][];
}

export interface CanvasStatusPayload {
  status: CanvasStatus;
}

export type ZoneLockedPayload = Zone;

export interface ZoneReleasedPayload {
  id: string;
  reason: ZoneReleaseReason;
}

export interface ChatSendPayload {
  text: string;
}

export type ChatSendError = "UNAUTHORIZED" | "INVALID" | "RATE_LIMITED";

export type ChatSendAck =
  | { ok: true }
  | { ok: false; error: ChatSendError; retryInMs?: number };

export interface ChatMessagePayload {
  id: string;
  uid: string;
  username: string;
  text: string;
  ts: number;
}

export interface PresenceCountPayload {
  online: number;
}

export interface ClientToServerEvents {
  "pixel:place": (
    payload: PixelPlacePayload,
    ack: (res: PixelPlaceAck) => void,
  ) => void;
  "chat:send": (
    payload: ChatSendPayload,
    ack: (res: ChatSendAck) => void,
  ) => void;
  "presence:heartbeat": () => void;
}

export interface ServerToClientEvents {
  "pixel:batch": (payload: PixelBatchPayload) => void;
  "canvas:status": (payload: CanvasStatusPayload) => void;
  "zone:locked": (payload: ZoneLockedPayload) => void;
  "zone:released": (payload: ZoneReleasedPayload) => void;
  "chat:message": (payload: ChatMessagePayload) => void;
  "presence:count": (payload: PresenceCountPayload) => void;
}

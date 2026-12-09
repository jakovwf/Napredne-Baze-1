/** tipovi Socket.IO događaja; isti fajl koriste front i bek */

import type { PixelsListedPayload, PixelsPurchasedPayload } from "./market";
import type { Zone, ZoneReleaseReason } from "./zones";

/**
 * status platna. kad status pređe iz `recovering` u `ready` (oporavak posle gubitka Redisa),
 * klijent MORA ponovo da preuzme celo platno (`GET /api/canvas`) i da odbaci bafer. verzija
 * posle oporavka može da bude MANJA nego pre pada (potezi koji nisu stigli u Cassandru su
 * izgubljeni), pa filtriranje `version <= X-Canvas-Version` ne sme da se oslanja na staru verziju.
 */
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
  | "ZONE_LOCKED"
  /** piksel je kupio drugi korisnik i vlasništvo još traje */
  | "PIXEL_OWNED";

export type PixelPlaceAck =
  /** balance: krediti posle poteza (nema ih za admina) */
  | { ok: true; cooldownMs: number; balance?: number }
  | {
      ok: false;
      error: PixelPlaceError;
      retryInMs?: number;
      lockId?: string;
      /** PIXEL_OWNED: ko je vlasnik i do kada (epoch ms) */
      ownerName?: string;
      ownedUntil?: number;
    };

/** batch promena: `v[i]` je verzija platna za `p[i] = [x, y, color]` */
export interface PixelBatchPayload {
  v: number[];
  p: [number, number, number][];
}

export interface CanvasStatusPayload {
  status: CanvasStatus;
}

/** nova aktivna zona */
export type ZoneLockedPayload = Zone;

/** zona više nije aktivna: vlasnik ju je otključao (manual) ili je istekla (expired) */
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
  /** ID poruke u stream-u chat:global (<ms>-<seq>) */
  id: string;
  uid: string;
  username: string;
  text: string;
  /** epoch ms */
  ts: number;
}

export interface PresenceCountPayload {
  online: number;
}

/** klijent → server */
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

/** server → klijent */
export interface ServerToClientEvents {
  "pixel:batch": (payload: PixelBatchPayload) => void;
  "canvas:status": (payload: CanvasStatusPayload) => void;
  "zone:locked": (payload: ZoneLockedPayload) => void;
  "zone:released": (payload: ZoneReleasedPayload) => void;
  /** neko je kupio piksele (vlasništvo ističe samo, pa za istek nema događaja) */
  "market:purchased": (payload: PixelsPurchasedPayload) => void;
  /** vlasnik je stavio piksele na prodaju ili ih skinuo (cena `null`) */
  "market:listed": (payload: PixelsListedPayload) => void;
  "chat:message": (payload: ChatMessagePayload) => void;
  "presence:count": (payload: PresenceCountPayload) => void;
}

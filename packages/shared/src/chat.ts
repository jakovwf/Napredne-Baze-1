/** pravila chata i online statusa; isti fajl koriste front i bek */

/** najveća dužina poruke (posle trim-a) */
export const CHAT_MAX_LENGTH = 200;

/** rate limit: najviše CHAT_RATE_LIMIT poruka u prozoru od CHAT_RATE_WINDOW_MS */
export const CHAT_RATE_LIMIT = 5;
export const CHAT_RATE_WINDOW_MS = 10_000;

/** koliko poslednjih poruka dobija klijent pri učitavanju */
export const CHAT_RECENT_COUNT = 50;

/** klijent šalje presence:heartbeat na ovoliko ms */
export const PRESENCE_HEARTBEAT_MS = 15_000;

/** korisnik je online ako mu je poslednji heartbeat mlađi od ovoga (3 propuštena heartbeat-a) */
export const PRESENCE_WINDOW_MS = 45_000;

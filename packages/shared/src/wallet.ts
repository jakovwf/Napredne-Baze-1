/** krediti za marketplace piksela; isti fajl koriste front i bek */

/** koliko kredita korisnik ima na početku (bek ga čita iz MARKET_START_CREDITS) */
export const MARKET_START_CREDITS_DEFAULT = 500;
/** koliko kredita donosi jedan uspešan potez (MARKET_EARN_PER_MOVE) */
export const MARKET_EARN_PER_MOVE_DEFAULT = 1;

/** odgovor GET /api/wallet */
export interface WalletResponse {
  balance: number;
}

/** kupovina piksela od sistema; isti fajl koriste front i bek */

/** osnovna cena jednog piksela, bez doprinosa heatmape */
export const MARKET_BASE_PRICE = 10;
/** najviše piksela u jednoj kupovini (pravougaonik) */
export const MARKET_MAX_PIXELS_PER_PURCHASE = 100;
/** najviše piksela koje jedan korisnik sme da poseduje istovremeno */
export const MARKET_MAX_OWNED_PER_USER = 500;
/** koliko minuta traje vlasništvo (bek ga čita iz MARKET_OWNERSHIP_MINUTES), 24 h */
export const MARKET_OWNERSHIP_MINUTES_DEFAULT = 1440;

/**
 * cena jednog piksela kod sistema: `10 + floor(sqrt(potezi))`, gde su `potezi` broj poteza u
 * heatmap ćeliji tog piksela. ista formula je u buy_pixels.lua; kupovinu odlučuje skripta,
 * a ova funkcija služi za prikaz cene unapred.
 */
export function pixelPrice(cellMoves: number): number {
  return MARKET_BASE_PRICE + Math.floor(Math.sqrt(Math.max(0, cellMoves)));
}

export interface PixelRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** broj piksela u pravougaoniku (granice su uključene) */
export function rectArea(r: PixelRect): number {
  return (r.x2 - r.x1 + 1) * (r.y2 - r.y1 + 1);
}

/** piksel koji neko poseduje; vlasništvo traje do `expiresAt` (epoch ms) */
export interface OwnedPixel {
  x: number;
  y: number;
  ownerId: string;
  ownerName: string;
  expiresAt: number;
}

/** događaj market:purchased: neko je kupio pravougaonik, vlasništvo traje do `expiresAt` */
export interface PixelsPurchasedPayload extends PixelRect {
  ownerId: string;
  ownerName: string;
  expiresAt: number;
}

/** GET /api/market/quote: cena pravougaonika unapred, bez kupovine */
export interface MarketQuoteResponse {
  pixels: number;
  /** ukupna cena po trenutnom heat-u */
  total: number;
  /** false ako je bar jedan piksel već nečiji */
  available: boolean;
  /** prvi zauzeti piksel, kad `available` nije true */
  taken?: { x: number; y: number };
}

/** POST /api/market/buy */
export interface MarketBuyRequest extends PixelRect {
  /** najviša ukupna cena koju kupac prihvata */
  maxTotal: number;
}

export interface MarketBuyResponse {
  pixels: number;
  total: number;
  /** krediti posle kupovine */
  balance: number;
  /** kraj vlasništva, epoch ms */
  expiresAt: number;
}

export type MarketBuyError =
  | "NOT_READY"
  | "INVALID_RECT"
  | "TOO_LARGE"
  | "ADMIN"
  | "ZONE_LOCKED"
  | "TAKEN"
  | "PRICE_CHANGED"
  | "INSUFFICIENT_FUNDS"
  | "OWNED_LIMIT";

/** telo greške za POST /api/market/buy; polja zavise od koda */
export interface MarketErrorBody {
  statusCode: number;
  code: MarketBuyError;
  message: string;
  /** PRICE_CHANGED, INSUFFICIENT_FUNDS: stvarna ukupna cena */
  total?: number;
  /** INSUFFICIENT_FUNDS: koliko kupac ima */
  balance?: number;
  /** TAKEN: prvi zauzeti piksel */
  x?: number;
  y?: number;
  /** OWNED_LIMIT: koliko piksela kupac već ima */
  owned?: number;
}

/** stavka istorije kredita (credit_ledger_by_user) */
export interface LedgerItem {
  id: string;
  /** epoch ms */
  createdAt: number;
  /** 'purchase' (kupovina od sistema); kasnije i prodaja između korisnika */
  kind: string;
  /** promena kredita, negativno za trošak */
  amount: number;
  balanceAfter: number;
  details: string;
}

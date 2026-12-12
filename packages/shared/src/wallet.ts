export const WALLET_START_CREDITS_DEFAULT = 500;
export const WALLET_EARN_PER_MOVE_DEFAULT = 1;

export interface WalletResponse {
  balance: number;
}

export interface LedgerItem {
  id: string;
  createdAt: number;
  kind: string;
  amount: number;
  balanceAfter: number;
  details: string;
}

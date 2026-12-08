// The venue client contract (05-API Part C): the engine trades every venue, paper or live,
// through this interface only.
import type { Side, Venue } from '../engine/router.ts';

export type Position = { sym: string; size: number; entryPrice: number }; // size signed, negative = short
/** trigger: set on a stop or take-profit order the venue holds; it fires a reduce-only market order there. */
export type OpenOrder = { ref: string; sym: string; side: Side; size: number; filled: number; price: number; reduceOnly: boolean; external: boolean; at: number; trigger?: number };
export type AccountState = {
  equityUsd: number;
  availableUsd: number;
  positions: Position[];
  orders: OpenOrder[];
  at: number;
  /** Collateral other than USD (SOL on deposit) inside equityUsd, at market value; null while it cannot be valued. */
  collateralUsd?: number | null;
  /** Positions the venue shows outside the account Flume trades (a Phoenix isolated subaccount): Flume cannot close them. */
  unmanaged?: Position[];
};

export type OrderRequest = {
  sym: string;
  side: Side;
  size: number; // base units
  type: 'market' | 'limit';
  price?: number; // limit only
  postOnly?: boolean;
  reduceOnly?: boolean;
  slippageBps: number;
  leverage?: number;
  clientId: string; // UUID
  /** Called with the venue reference before the order leaves (Phoenix: the transaction signature). */
  onRef?: (ref: string) => void;
};
export type OrderResult = { ref: string; status: 'sent' | 'resting'; venueOrderId?: unknown };
/** A position's exits held by the venue: `side` closes it, `size` caps what each closes, the ids are Flume's order ids. */
export type StopRequest = { sym: string; side: Side; size: number; tp: number | null; sl: number | null; tpId: string; slId: string };

export type VenueFill = {
  id: string; // venue fill id; unique per venue
  venue: Venue;
  sym: string;
  side: Side;
  size: number;
  price: number;
  fee: number; // USD
  liquidity: 'taker' | 'maker';
  orderRef: string | null; // the venue reference of the order, when known
  ts: number;
};

export type VenueErrorCode = 'bad_key' | 'no_account' | 'rejected' | 'rate_limited' | 'unavailable' | 'revoked' | 'not_installed';
export class VenueError extends Error {
  code: VenueErrorCode;
  constructor(code: VenueErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface VenueClient {
  readonly venue: Venue;
  /** bps this account adds to the venue's own fee on each order (Pacifica's builder fee, once approved). */
  readonly feeBps?: number;
  /** Validate access, load the account, start fill polling. */
  connect(): Promise<AccountState>;
  /** Stop timers. */
  close(): void;
  /** Last account: equity, available margin, positions, open orders. */
  state(): AccountState | null;
  refresh(): Promise<AccountState>;
  place(order: OrderRequest): Promise<OrderResult>;
  /** Cancel one resting order by its venue reference. */
  cancel(sym: string, ref: string): Promise<void>;
  /** Cancel every order Flume can see on the account. */
  cancelAll(): Promise<void>;
  /** Place a stop and a target the venue itself fires (at the mark price, as reduce-only market orders), so they hold
   *  while Flume is down. Only venues that keep such orders for Flume have it. */
  setStops?(r: StopRequest): Promise<void>;
  /** Cancel one of those by its id; one already fired or gone is not an error the caller needs. */
  cancelStop?(sym: string, id: string): Promise<void>;
  /** Close every position with reduce-only market orders, retrying; throws if positions remain. */
  flatten(slippageBps: number): Promise<void>;
  /** Deliver each new fill once. */
  onFill(cb: (f: VenueFill) => void): void;
  /** USD moved into the account since `sinceMs` (deposits positive, withdrawals negative), from the venue's own records. */
  transfers?(sinceMs: number): Promise<number>;
}

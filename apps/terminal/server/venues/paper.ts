// Paper venue, Blueprint §11.7: market orders sweep the venue's real book at the volume-weighted
// price and pay its taker fee; post-only limit orders rest (in memory) and fill at their price, with
// the maker fee, once the real book crosses them; realised PnL goes to cash when a position shrinks.
import { randomUUID } from 'node:crypto';
import { sweep, type Side, type Venue } from '../engine/router.ts';
import type { MarketFeed } from './feed.ts';
import { VenueError, type AccountState, type OpenOrder, type OrderRequest, type StopRequest, type VenueClient, type VenueFill } from './types.ts';

export type Position = { sym: string; size: number; entryPrice: number }; // size signed, negative = short
// leverage: per market, as Pacifica keeps it, set by the last opening order there.
export type PaperVenue = { cash: number; positions: Position[]; leverage?: Record<string, number> };

export const PAPER_MARGIN_X = 5; // §11.7: available margin approximated at 5x, unless the account sets its leverage

/** Apply one fill to a venue account. Returns the fee charged and the PnL realised. */
export function applyFill(acct: PaperVenue, sym: string, side: Side, size: number, price: number, feeBps: number) {
  const fee = (size * price * feeBps) / 10_000;
  const delta = side === 'buy' ? size : -size;
  let pos = acct.positions.find((p) => p.sym === sym);
  if (!pos) {
    pos = { sym, size: 0, entryPrice: 0 };
    acct.positions.push(pos);
  }

  let realized = 0;
  if (pos.size === 0 || Math.sign(pos.size) === Math.sign(delta)) {
    pos.entryPrice = (Math.abs(pos.size) * pos.entryPrice + size * price) / (Math.abs(pos.size) + size);
    pos.size += delta;
  } else {
    const closed = Math.min(size, Math.abs(pos.size));
    realized = closed * (price - pos.entryPrice) * Math.sign(pos.size);
    const next = pos.size + delta;
    if (Math.sign(next) === Math.sign(delta) && next !== 0) pos.entryPrice = price; // flipped: the rest opens at the fill
    pos.size = Math.abs(next) < 1e-12 ? 0 : next;
  }
  if (pos.size === 0) acct.positions = acct.positions.filter((p) => p !== pos);
  acct.cash += realized - fee;
  return { fee, realized };
}

/** Equity and free margin of one venue account, valued at `markOf(sym)` (mid). */
export function valuation(acct: PaperVenue, markOf: (sym: string) => number | null, marginX = PAPER_MARGIN_X) {
  let upnl = 0;
  let gross = 0;
  let margin = 0;
  for (const p of acct.positions) {
    const m = markOf(p.sym) ?? p.entryPrice;
    upnl += p.size * (m - p.entryPrice);
    gross += Math.abs(p.size) * m;
    margin += (Math.abs(p.size) * m) / (acct.leverage?.[p.sym] ?? marginX);
  }
  const equity = acct.cash + upnl;
  return { equity, available: equity - margin, gross };
}

export const newPaperVenue = (balance: number): PaperVenue => ({ cash: balance, positions: [] });

/** `v` on a venue's step (a lot or a tick), without float dust: 0.1 + 0.2 lands on 0.3. */
const onStep = (v: number, step: number, to: (n: number) => number) => Number((to(v / step + 1e-9) * step).toFixed(10));

const mid = (feed: MarketFeed, sym: string) => {
  const b = feed.book(sym);
  return b?.bids[0] && b.asks[0] ? (b.bids[0].price + b.asks[0].price) / 2 : null;
};

/** A paper account on one venue as a VenueClient. `save` persists cash and positions after each change. */
export function paperClient(venue: Venue, feed: MarketFeed, acct: PaperVenue, save: (a: PaperVenue) => void, marginX: () => number = () => PAPER_MARGIN_X): VenueClient {
  let orders: (OpenOrder & { feeBps: number })[] = [];
  const listeners: ((f: VenueFill) => void)[] = [];
  let timer: NodeJS.Timeout | undefined;
  const fees = () => feed.fees(orders[0]?.sym ?? '') ?? { takerBps: 0, makerBps: 0 };

  function fill(sym: string, side: Side, size: number, price: number, feeBps: number, liquidity: 'taker' | 'maker', orderRef: string) {
    const { fee } = applyFill(acct, sym, side, size, price, feeBps);
    save(acct);
    const f: VenueFill = { id: `paper:${venue}:${randomUUID()}`, venue, sym, side, size, price, fee, liquidity, orderRef, ts: Date.now() };
    for (const cb of listeners) cb(f);
  }

  // Stops and targets fire as Pacifica's do: once the price passes the trigger (mid here, the mark there), a reduce-only
  // market order for what the position still holds. One that finds the book too thin stays and tries again.
  async function fireStops() {
    for (const o of orders.filter((x) => x.trigger !== undefined)) {
      const m = mid(feed, o.sym);
      const above = (o.side === 'sell') === o.ref.endsWith(':tp'); // a long's target and a short's stop fire upward
      if (m === null || (above ? m < o.trigger! : m > o.trigger!)) continue;
      const pos = acct.positions.find((p) => p.sym === o.sym)?.size ?? 0;
      const size = (o.side === 'buy' ? pos < 0 : pos > 0) ? Math.min(o.size, Math.abs(pos)) : 0;
      orders = orders.filter((x) => x !== o);
      if (size > 0) await client.place({ sym: o.sym, side: o.side, size, type: 'market', reduceOnly: true, slippageBps: 300, clientId: o.ref.replace(/:(tp|sl)$/, '') }).catch(() => (orders = [...orders, o]));
    }
  }

  // Resting post-only orders fill at their own price once the real book trades through them. A reduce-only one fills
  // only what the position still holds then, and the rest is cancelled: it never opens the other side.
  function crossCheck() {
    void fireStops();
    for (const o of orders.filter((x) => x.trigger === undefined)) {
      const b = feed.book(o.sym);
      const crossed = o.side === 'buy' ? (b?.asks[0]?.price ?? Infinity) <= o.price : (b?.bids[0]?.price ?? -Infinity) >= o.price;
      if (!crossed) continue;
      orders = orders.filter((x) => x !== o);
      const pos = acct.positions.find((p) => p.sym === o.sym)?.size ?? 0;
      const size = !o.reduceOnly ? o.size : (o.side === 'buy' ? pos < 0 : pos > 0) ? Math.min(o.size, Math.abs(pos)) : 0;
      if (size > 0) fill(o.sym, o.side, size, o.price, feed.fees(o.sym)?.makerBps ?? 0, 'maker', o.ref);
    }
  }

  const state = (): AccountState => {
    const v = valuation(acct, (s) => mid(feed, s), marginX());
    // Resting orders hold margin until they fill or are cancelled, as on the venues.
    const held = orders.filter((o) => !o.reduceOnly).reduce((n, o) => n + (o.size * o.price) / (acct.leverage?.[o.sym] ?? marginX()), 0);
    const shown = orders.map(({ feeBps: _, ...o }) => ({ ...o, ref: o.ref.replace(/:(tp|sl)$/, '') }));
    return { equityUsd: v.equity, availableUsd: v.available - held, positions: acct.positions.map((p) => ({ ...p })), orders: shown, at: Date.now() };
  };

  const client: VenueClient = {
    venue,
    async connect() {
      timer ??= setInterval(crossCheck, 500);
      timer.unref();
      return state();
    },
    close() {
      clearInterval(timer);
      timer = undefined;
    },
    state,
    async refresh() {
      return state();
    },
    async place(o: OrderRequest) {
      const b = feed.book(o.sym);
      const f = feed.fees(o.sym);
      if (!b || !f) throw new VenueError('unavailable', `${venue} has no book for ${o.sym} yet.`);
      let size = o.size;
      if (o.reduceOnly) {
        const pos = acct.positions.find((p) => p.sym === o.sym);
        const reducible = pos && (o.side === 'buy' ? pos.size < 0 : pos.size > 0) ? Math.abs(pos.size) : 0;
        if (!reducible) throw new VenueError('rejected', 'Nothing to reduce: no position on the other side.');
        size = Math.min(size, reducible);
      }
      // Live venues take whole lots (the size floors) and whole ticks (the price rounds); paper does the same so its
      // fills match. A close of the whole position keeps its size, so one opened before paper rounded still closes.
      const lot = feed.lot(o.sym);
      const whole = o.reduceOnly && size === Math.abs(acct.positions.find((p) => p.sym === o.sym)?.size ?? NaN);
      if (lot && !whole) size = onStep(size, lot, Math.floor);
      if (!(size > 0)) throw new VenueError('rejected', `The size is below ${venue}'s lot of ${lot} ${o.sym}.`);
      if (!o.reduceOnly && o.leverage) acct.leverage = { ...acct.leverage, [o.sym]: o.leverage };
      const ref = o.clientId; // the Flume order id, so fills link to the journal
      if (o.type === 'market') {
        const m = mid(feed, o.sym)!;
        const limit = o.side === 'buy' ? m * (1 + o.slippageBps / 10_000) : m * (1 - o.slippageBps / 10_000);
        const { filled, avg } = sweep(o.side === 'buy' ? b.asks : b.bids, size, limit, o.side);
        if (!avg || filled < size * (1 - 1e-9)) throw new VenueError('rejected', `The book cannot fill ${size} ${o.sym} within ${o.slippageBps} bps.`);
        fill(o.sym, o.side, size, avg, f.takerBps, 'taker', ref);
        return { ref, status: 'sent' };
      }
      const tick = feed.tick?.(o.sym);
      const price = tick ? onStep(o.price!, tick, Math.round) : o.price!;
      const crosses = o.side === 'buy' ? price >= (b.asks[0]?.price ?? Infinity) : price <= (b.bids[0]?.price ?? -Infinity);
      if (o.postOnly !== false && crosses) throw new VenueError('rejected', 'This post-only order would trade at once; move the price away from the market.');
      let rest = size;
      if (crosses) {
        // GTC: what the book holds up to the limit trades now, at the book's prices and the taker fee; the rest rests.
        const { filled, avg } = sweep(o.side === 'buy' ? b.asks : b.bids, size, price, o.side);
        if (avg) fill(o.sym, o.side, filled, avg, f.takerBps, 'taker', ref);
        rest = Number((size - filled).toFixed(10));
        if (!(rest > 0)) return { ref, status: 'sent' };
      }
      orders.push({ ref, sym: o.sym, side: o.side, size: rest, filled: 0, price, reduceOnly: !!o.reduceOnly, external: false, at: Date.now(), feeBps: f.makerBps });
      return { ref, status: 'resting' };
    },
    async cancel(_sym, ref) {
      orders = orders.filter((o) => o.ref.replace(/:(tp|sl)$/, '') !== ref);
    },
    // Held in memory, as the resting orders are: a restart drops them, and the agent's own watch takes over.
    async setStops(r: StopRequest) {
      const pos = acct.positions.find((p) => p.sym === r.sym)?.size ?? 0;
      if (!(r.side === 'buy' ? pos < 0 : pos > 0)) throw new VenueError('rejected', 'Position not found.');
      const at = Date.now();
      for (const [id, trigger, kind] of [[r.tpId, r.tp, 'tp'], [r.slId, r.sl, 'sl']] as const) {
        if (trigger === null) continue;
        orders.push({ ref: `${id}:${kind}`, sym: r.sym, side: r.side, size: r.size, filled: 0, price: trigger, trigger, reduceOnly: true, external: false, at, feeBps: 0 });
      }
    },
    async cancelStop(_sym, id) {
      orders = orders.filter((o) => o.ref.replace(/:(tp|sl)$/, '') !== id);
    },
    async cancelAll() {
      orders = [];
    },
    async flatten(slippageBps) {
      for (const p of [...acct.positions]) {
        await client.place({ sym: p.sym, side: p.size > 0 ? 'sell' : 'buy', size: Math.abs(p.size), type: 'market', reduceOnly: true, slippageBps, clientId: randomUUID() });
      }
      if (acct.positions.length) throw new VenueError('rejected', `${venue}: positions remain after flatten.`);
    },
    onFill(cb) {
      listeners.push(cb);
    },
  };
  void fees;
  return client;
}

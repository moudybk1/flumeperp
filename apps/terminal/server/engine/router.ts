// Routing, Blueprint §11.1. Pure functions, no I/O.

export type Venue = 'pacifica' | 'phoenix';
export type Side = 'buy' | 'sell';
export type Level = { price: number; size: number };

export type VenueBook = {
  venue: Venue;
  bids: Level[]; // best first
  asks: Level[]; // best first
  takerFeeBps: number;
  tradable: boolean; // the user can trade there AND the feed is live
};

export type Quote = {
  venue: Venue;
  fillable: number;
  avgPrice: number | null;
  takerFeeBps: number;
  effectivePrice: number | null; // all-in: average price with the taker fee folded in
  tradable: boolean;
  complete: boolean;
};

export type Route = {
  at: number;
  sym: string;
  side: Side;
  size: number;
  limit: number | null;
  chosen: Venue | null;
  savedBps: number | null;
  quotes: Quote[];
};

const mid = (b: VenueBook) => (b.bids[0] && b.asks[0] ? (b.bids[0].price + b.asks[0].price) / 2 : null);

/** Walk levels best first; stop when `size` is filled or the next level is beyond `limit`. */
export function sweep(levels: Level[], size: number, limit: number, side: Side) {
  let filled = 0;
  let cost = 0;
  for (const l of levels) {
    if (filled >= size) break;
    if (side === 'buy' ? l.price > limit : l.price < limit) break;
    const take = Math.min(l.size, size - filled);
    filled += take;
    cost += take * l.price;
  }
  return { filled, avg: filled > 0 ? cost / filled : null };
}

/** Price `size` base units on every venue's book, fees included, and pick the cheapest complete, tradable venue. */
export function route(sym: string, side: Side, size: number, books: VenueBook[], slippageBps: number, at = Date.now()): Route {
  // The limit comes from the books Flume can trade on: a dead feed's last mid must not set it. With none tradable
  // nothing is chosen anyway, and every book still gets a price for the view.
  const live = books.filter((b) => b.tradable);
  const mids = (live.length ? live : books).map(mid).filter((m) => m !== null);
  const s = slippageBps / 10_000;
  const limit = mids.length === 0 ? null : side === 'buy' ? Math.min(...mids) * (1 + s) : Math.max(...mids) * (1 - s);

  const quotes: Quote[] = books.map((b) => {
    const { filled, avg } = limit === null ? { filled: 0, avg: null } : sweep(side === 'buy' ? b.asks : b.bids, size, limit, side);
    const fee = b.takerFeeBps / 10_000;
    return {
      venue: b.venue,
      fillable: filled,
      avgPrice: avg,
      takerFeeBps: b.takerFeeBps,
      effectivePrice: avg === null ? null : side === 'buy' ? avg * (1 + fee) : avg * (1 - fee),
      tradable: b.tradable,
      complete: size > 0 && filled >= size * (1 - 1e-9), // float sums of level sizes
    };
  });

  // Lower is better for a buy, higher for a sell.
  const better = (a: Quote, b: Quote) => (side === 'buy' ? a.effectivePrice! < b.effectivePrice! : a.effectivePrice! > b.effectivePrice!);
  const complete = quotes.filter((q) => q.complete);
  const chosen = complete.filter((q) => q.tradable).reduce<Quote | null>((best, q) => (!best || better(q, best) ? q : best), null);
  const worst = complete.reduce<Quote | null>((w, q) => (!w || better(w, q) ? q : w), null);

  let savedBps: number | null = null;
  if (chosen && worst) {
    const c = chosen.effectivePrice!;
    const w = worst.effectivePrice!;
    savedBps = ((side === 'buy' ? w - c : c - w) / w) * 10_000;
  }
  return { at, sym, side, size, limit, chosen: chosen?.venue ?? null, savedBps, quotes };
}

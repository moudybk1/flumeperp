// Market views for the API (05-API §A.5) and the books the router prices on.
import type { Venue, VenueBook } from './router.ts';
import type { MarketFeed } from '../venues/feed.ts';

export const STALE_MS = 10_000; // a book older than this is stale; orders to that venue are refused

export function venueView(f: MarketFeed, sym: string, depth = 0) {
  const b = f.book(sym);
  const t = f.ticker(sym);
  const fees = f.fees(sym);
  const bestBid = b?.bids[0]?.price ?? null;
  const bestAsk = b?.asks[0]?.price ?? null;
  const mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const ageMs = b ? Date.now() - b.at : null;
  return {
    venue: f.venue,
    live: f.live() && ageMs !== null && ageMs < STALE_MS,
    bestBid,
    bestAsk,
    mid,
    spreadBps: mid !== null ? ((bestAsk! - bestBid!) / mid) * 10_000 : null,
    mark: t?.mark ?? null,
    oracle: t?.oracle ?? null,
    prevDay: t?.prevDay ?? null,
    volume24hUsd: t?.volume24hUsd ?? null,
    openInterest: t?.openInterest ?? null,
    fundingHourly: t?.fundingHourly ?? null,
    makerFeeBps: fees?.makerBps ?? null,
    takerFeeBps: fees?.takerBps ?? null,
    tick: f.tick?.(sym) ?? null, // limit prices round to it (Pacifica)
    ageMs,
    bids: depth && b ? b.bids.slice(0, depth) : [],
    asks: depth && b ? b.asks.slice(0, depth) : [],
  };
}

export type VenueView = ReturnType<typeof venueView>;

export function marketView(feeds: MarketFeed[], sym: string, depth = 0) {
  const venues = feeds.map((f) => venueView(f, sym, depth));
  const rated = venues.filter((v) => v.fundingHourly !== null).sort((a, b) => a.fundingHourly! - b.fundingHourly!);
  const low = rated[0];
  const high = rated[rated.length - 1];
  // Long where funding is lower, short where it is higher; null until both venues report a rate.
  const funding =
    rated.length >= 2 && low && high
      ? { sym, longVenue: low.venue, shortVenue: high.venue, hourly: high.fundingHourly! - low.fundingHourly!, apr: (high.fundingHourly! - low.fundingHourly!) * 24 * 365 }
      : null;
  return { sym, venues, funding };
}

export type MarketView = ReturnType<typeof marketView>;

/** Books the router can price: venues with a book and a known taker fee. */
export function routableBooks(feeds: MarketFeed[], sym: string, tradable: (venue: Venue, live: boolean) => boolean): VenueBook[] {
  const out: VenueBook[] = [];
  for (const f of feeds) {
    const b = f.book(sym);
    const fees = f.fees(sym);
    if (!b || !fees) continue;
    const live = f.live() && Date.now() - b.at < STALE_MS;
    out.push({ venue: f.venue, bids: b.bids, asks: b.asks, takerFeeBps: fees.takerBps, tradable: tradable(f.venue, live) });
  }
  return out;
}

/** Base size for a USD notional at the reference price: the mid of the first venue with a live book, else with any book (Blueprint §10.3). */
export function sizeForUsd(feeds: MarketFeed[], sym: string, usd: number) {
  const fresh = (f: MarketFeed) => f.live() && Date.now() - (f.book(sym)?.at ?? 0) < STALE_MS;
  for (const f of [...feeds.filter(fresh), ...feeds.filter((f) => !fresh(f))]) {
    const b = f.book(sym);
    const bid = b?.bids[0]?.price;
    const ask = b?.asks[0]?.price;
    if (bid && ask) return usd / ((bid + ask) / 2);
  }
  return null;
}

export function midOf(f: MarketFeed, sym: string) {
  const b = f.book(sym);
  return b?.bids[0] && b.asks[0] ? (b.bids[0].price + b.asks[0].price) / 2 : null;
}

// The web app talks only to /api (05-API). Types come straight from the server modules.
import { useEffect, useState } from 'react';
import type { MarketView as MarketBase, VenueView as VenueBase } from '../../server/engine/markets.ts';
import type { Route, Venue } from '../../server/engine/router.ts';
import type { Account, EventRow, FillRow, OrderRecord, OrderRow, RouteRow } from '../../server/engine/session.ts';
import type { PlanView } from '../../server/engine/plans.ts';
import type { Insight } from '../../server/engine/agent.ts';
import type { Candle, Interval, Trade } from '../../server/venues/feed.ts';

export type { Account, Candle, EventRow, FillRow, Insight, Interval, OrderRecord, OrderRow, PlanView, Route, RouteRow, Trade, Venue };
/** The markets list (GET /api/markets, the stream) adds each venue's lot, null until the venue has said it. */
export type VenueView = VenueBase & { lot?: number | null };
export type MarketView = Omit<MarketBase, 'venues'> & { venues: VenueView[] };
export type Config = {
  mode: 'paper' | 'live';
  switchUrl: string | null; // the terminal in the other mode, when the server names one
  markets: string[];
  paperBalanceUsd: number;
  slippageBps: number;
  caps: { orderUsd: number; positionUsd: number; dailyLossUsd: number };
  builder: { pacifica: string | null; pacificaFeeBps: number; phoenix: boolean };
  venues: { id: Venue; name: string; appUrl: string }[];
};
export type Me = { wallet: string | null; guest: boolean; mode: 'paper' | 'live' };
export type Side = 'buy' | 'sell';

export class ApiError extends Error {
  field?: string;
  status?: number;
  constructor(message: string, field?: string, status?: number) {
    super(message);
    this.field = field;
    this.status = status;
  }
}

/** Called when a call that needs a session answers "Sign in first": the cookie stopped working (a server restart, a sign-out). */
export const sessionLost: { listener: (() => void) | null } = { listener: null };

export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(
    `/api${path}`,
    body === undefined && !method ? {} : { method: method ?? 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) },
  );
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (data?.error === 'unauthorized' && path !== '/me') sessionLost.listener?.(); // /me is how the app asks
    const message = data?.message ?? `The server answered ${res.status}. Try again.`;
    // No JSON means the proxy answered (a 502/504) or the server died mid-request: not a refusal, so not an ApiError.
    // A caller that sent an order then treats the outcome as unknown.
    throw data ? new ApiError(message, data.field, res.status) : new Error(message);
  }
  return data as T;
}

/** GET `path` now and every `everyMs`; null path pauses. Keeps the last good value while a refresh is in flight. */
export function usePoll<T>(path: string | null, everyMs: number, bump = 0): T | null {
  const [state, setState] = useState<{ path: string | null; value: T | null }>({ path: null, value: null });
  useEffect(() => {
    if (!path) return;
    let stop = false;
    const load = () => api<T>(path).then((value) => !stop && setState({ path, value }), () => {});
    load();
    const t = setInterval(load, everyMs);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [path, everyMs, bump]);
  return state.path === path ? state.value : null; // never show another market's data
}

export const VENUES: Venue[] = ['pacifica', 'phoenix'];
export const VENUE_NAMES: Record<Venue, string> = { pacifica: 'Pacifica', phoenix: 'Phoenix' };
export const VENUE_SHORT: Record<Venue, string> = { pacifica: 'PAC', phoenix: 'PHX' };

/** Display decimals for a price level of this size (SOL 0.01, ETH 0.1 / 0.01, BTC 1 / 0.1). */
export const priceDecimals = (p: number) => (p >= 10_000 ? 1 : p >= 10 ? 2 : 4);
/** A venue price at its natural precision; `extra` adds digits for all-in prices so bps differences show. */
export const fmtPrice = (p: number | null | undefined, extra = 0) =>
  p == null || !Number.isFinite(p) ? '—' : p.toLocaleString('en-US', { minimumFractionDigits: priceDecimals(p) + extra, maximumFractionDigits: priceDecimals(p) + extra });
export const fmtUsd = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** USD with cents, or four decimals under a dollar (funding per hour is often fractions of a cent). */
export const fmtUsdFine = (n: number | null | undefined) =>
  n == null ? '—' : Math.abs(n) < 1 && n !== 0 ? `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(4)}` : fmtUsd(n);
export const fmtCompactUsd = (n: number | null | undefined) =>
  n == null ? '—' : `$${n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 })}`;
export const fmtSize = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 5 });
export const fmtBps = (n: number | null | undefined, d = 1) => (n == null ? '—' : `${n.toFixed(d)} bps`);
export const fmtPct = (n: number | null | undefined, d = 2) => (n == null ? '—' : `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(d)}%`);
/** Funding per hour as a signed percent, e.g. +0.0013%. */
export const fmtFunding = (f: number | null | undefined) => (f == null ? '—' : `${f >= 0 ? '+' : '-'}${Math.abs(f * 100).toFixed(4)}%`);
// Times are UTC everywhere, as the chart and the day's loss count them; the labels around them say so.
export const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false, timeZone: 'UTC' });
export const fmtDateTime = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'UTC' });
export const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export const midOfSym = (markets: MarketView[] | null, sym: string) => markets?.find((m) => m.sym === sym)?.venues.find((v) => v.mid !== null)?.mid ?? null;

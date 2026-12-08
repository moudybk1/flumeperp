// One trading session per signed-in user: venue clients (paper or live), routed and named orders
// through the risk gate, the order/fill/route journal, closes, Kill/Resume, the daily loss limit,
// stale-data protection, and pushes to the user's open streams.
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { alert, all, event, get, run } from '../db.ts';
import { route, type Route, type Side, type Venue } from './router.ts';
import { midOf, routableBooks, sizeForUsd, STALE_MS } from './markets.ts';
import { clampSettings, gate, RiskError, type Killed, type Settings } from './risk.ts';
import { newPaperVenue, paperClient, type PaperVenue } from '../venues/paper.ts';
import type { MarketFeed } from '../venues/feed.ts';
import { VenueError, type StopRequest, type VenueClient, type VenueFill } from '../venues/types.ts';

export const VENUES: Venue[] = ['pacifica', 'phoenix'];
export const NAMES: Record<Venue, string> = { pacifica: 'Pacifica', phoenix: 'Phoenix' };
export type Source = 'manual' | 'twap' | 'pair' | 'agent' | 'kill';
export type VenueState = { state: 'connected' | 'not_connected' | 'error' | 'revoked'; message: string | null };

export type OrderInput = {
  sym: string;
  side: Side;
  size?: number;
  notionalUsd?: number;
  type?: 'market' | 'limit';
  price?: number;
  postOnly?: boolean;
  reduceOnly?: boolean;
  venue: Venue | 'auto';
  slippageBps?: number;
  leverage?: number; // a plan's own; else the account's
};
export type OrderRecord = {
  id: string;
  venue: Venue | null;
  sym: string;
  side: Side;
  size: number;
  type: 'market' | 'limit';
  price: number | null;
  status: 'sent' | 'resting' | 'rejected' | 'filled' | 'unknown'; // unknown: it left, and no answer came in time; it may still fill
  ref: string | null;
  error?: string;
  route?: Route | null;
  fill?: { size: number; price: number }; // what filled by the time the venue answered: size and average price
};

export class RateLimited extends Error {}

/** Live venue clients come from the live modules; paper mode never calls this. */
export type LiveFactory = (venue: Venue, user: { id: number; wallet: string }, fillsSince: number) => Promise<VenueClient | null>;
let liveFactory: LiveFactory = async () => null;
export const setLiveFactory = (f: LiveFactory) => (liveFactory = f);

type Push = (event: string, data: unknown) => void;
const today = () => new Date().toISOString().slice(0, 10);
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
/** An account state older than this is not trusted: nothing opens on it, and the venue shows as not answering. */
const STALE_ACCOUNT_MS = 30_000;
// ponytail: live accounts are polled over REST. Pacifica gives an IP without an API key 100 credits a minute, and one
// user costs about 50 at this pace; move to the venues' account WebSockets before several users trade live.
const TICK_MS = config.mode === 'live' ? 5_000 : 3_000;

export function createSessions(feeds: MarketFeed[]) {
  const sessions = new Map<number, Session>();
  const feed = (v: Venue) => feeds.find((f) => f.venue === v)!;
  const usedAt = new Map<number, number>();

  async function open(user: { id: number; wallet: string }) {
    usedAt.set(user.id, Date.now());
    let s = sessions.get(user.id);
    if (!s) {
      s = new Session(user, feed);
      sessions.set(user.id, s);
      s.ready = s.start();
    }
    await s.ready; // a second request that arrives while the venues are still connecting waits for them too
    return s;
  }
  /**
   * Drop guest sessions unused for `idleMs` that nobody watches and that hold nothing (no plan, position or resting
   * order), so a public paper server does not tick every past visitor forever. The next request restores one from
   * the database. Returns the user ids dropped.
   */
  function evict(idleMs: number, busy: (s: Session) => boolean) {
    const out: number[] = [];
    for (const [uid, s] of sessions) {
      if (!s.user.wallet.startsWith('guest:') || s.watchers() || Date.now() - (usedAt.get(uid) ?? 0) < idleMs || busy(s)) continue;
      if (s.venuesView().some((v) => v.positions.length || v.orders.length)) continue;
      s.stop();
      sessions.delete(uid);
      usedAt.delete(uid);
      out.push(uid);
    }
    return out;
  }
  return { open, evict, get: (uid: number) => sessions.get(uid), all: () => [...sessions.values()] };
}

export class Session {
  readonly user: { id: number; wallet: string };
  readonly clients = new Map<Venue, VenueClient>();
  readonly venueState = new Map<Venue, VenueState>(VENUES.map((v) => [v, { state: 'not_connected', message: null }]));
  private feed: (v: Venue) => MarketFeed;
  private pushers = new Set<Push>();
  private orderTimes: number[] = [];
  private timer?: NodeJS.Timeout;
  private warnedDay = '';
  private silentSince = new Map<Venue, number>();
  // Journal check, per `venue:sym`: the venue's position less the fills Flume booked, taken while no order was on its
  // way, and when that stopped holding. See checkJournal.
  private offsets = new Map<string, number>();
  private offsetSeen = new Map<string, { offset: number; since: number }>(); // the offset seen, unchanged since, before one is adopted
  private mismatchSince = new Map<string, number>();
  private outsideSaid = new Map<Venue, string>();
  private connectTriedAt = new Map<Venue, number>();
  ready: Promise<void> = Promise.resolve();
  private fillListeners = new Set<(orderId: string | null, f: VenueFill) => void>();
  /** Plans hook: stop every running plan (the Kill calls it first). */
  stopPlans: (outcome: 'killed') => void = () => {};

  constructor(user: { id: number; wallet: string }, feed: (v: Venue) => MarketFeed) {
    this.user = user;
    this.feed = feed;
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────
  async start() {
    for (const v of VENUES) await this.connectVenue(v);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }
  stop() {
    clearInterval(this.timer);
    for (const c of this.clients.values()) c.close();
  }
  /** A Kill is running now: a second one would return before it is done. */
  get killRunning() {
    return this.killing;
  }

  /** (Re)build one venue's client: paper always connects; live needs an active stored key. */
  async connectVenue(v: Venue) {
    this.clients.get(v)?.close();
    this.clients.delete(v);
    this.forgetJournal(v); // a new client, perhaps a new key or a reset paper account: offsets are taken afresh
    this.connectTriedAt.set(v, Date.now());
    const was = this.venueState.get(v)!.state;
    let client: VenueClient | null;
    try {
      if (config.mode === 'paper') {
        const row = get<{ json: string }>('select json from paper_accounts where user_id = ? and venue = ?', this.user.id, v);
        const acct: PaperVenue = row ? JSON.parse(row.json) : newPaperVenue(config.paperBalanceUsd);
        this.dropResting(v); // paper resting orders live in the client's memory: a new client starts with none
        client = paperClient(
          v,
          this.feed(v),
          acct,
          (a) =>
            run(
              'insert into paper_accounts (user_id, venue, json, updated_at) values (?, ?, ?, ?) on conflict(user_id, venue) do update set json = excluded.json, updated_at = excluded.updated_at',
              this.user.id, v, JSON.stringify(a), Date.now(),
            ),
          () => this.settings().leverage, // free margin at the leverage the user trades at
        );
      } else {
        // Fills since the last order Flume sent there are read again (the journal drops the ones it has), so a fill
        // that landed while the server was down still reaches its order and its plan.
        const last = get<{ t: number | null }>('select max(created_at) t from orders where user_id = ? and venue = ?', this.user.id, v)?.t;
        client = await liveFactory(v, this.user, last ? Math.max(last - 60_000, Date.now() - 86_400_000) : Date.now());
      }
      if (!client) {
        this.venueState.set(v, { state: 'not_connected', message: null });
        return;
      }
      // Fills already on the account when the session starts are history, not news (the live client skips them).
      client.onFill((f) => this.onFill(f));
      await client.connect();
      this.clients.set(v, client);
      this.venueState.set(v, { state: 'connected', message: null });
    } catch (e) {
      const revoked = e instanceof VenueError && (e.code === 'revoked' || e.code === 'bad_key');
      if (revoked) run("update venue_keys set status = 'revoked' where user_id = ? and venue = ?", this.user.id, v);
      this.venueState.set(v, { state: revoked ? 'revoked' : 'error', message: (e as Error).message });
      if (was !== 'error' && was !== 'revoked') alert(this.user.id, 'venue_down', `${NAMES[v]} did not connect: ${(e as Error).message}${revoked ? '' : ' Trying again every 30 s.'}`, { venue: v });
    }
    this.push('venues', this.venuesView());
  }

  // ── streams ────────────────────────────────────────────────────────────────
  subscribe(p: Push) {
    this.pushers.add(p);
    return () => this.pushers.delete(p);
  }
  /** Open streams on this session. */
  watchers() {
    return this.pushers.size;
  }
  push(eventName: string, data: unknown) {
    for (const p of this.pushers) p(eventName, data);
  }
  onFills(cb: (orderId: string | null, f: VenueFill) => void) {
    this.fillListeners.add(cb);
    return () => this.fillListeners.delete(cb);
  }

  // ── settings ───────────────────────────────────────────────────────────────
  settings(): Settings {
    const row = get<{ json: string }>('select json from settings where user_id = ?', this.user.id);
    return clampSettings(row ? JSON.parse(row.json) : {}, config.caps);
  }
  saveSettings(patch: Partial<Settings>) {
    const next = clampSettings({ ...this.settings(), ...patch }, config.caps);
    run(
      'insert into settings (user_id, json, updated_at) values (?, ?, ?) on conflict(user_id) do update set json = excluded.json, updated_at = excluded.updated_at',
      this.user.id, JSON.stringify(next), Date.now(),
    );
    if (this.clients.size) this.push('account', this.account()); // leverage moves free margin: every open view updates
    return next;
  }

  // ── account view (05-API §A.7) ─────────────────────────────────────────────
  venuesView() {
    return VENUES.map((v) => {
      const st = this.clients.get(v)?.state();
      const vs = this.venueState.get(v)!;
      return { venue: v, state: vs.state, message: vs.message, equityUsd: st?.equityUsd ?? null, availableUsd: st?.availableUsd ?? null, positions: st?.positions ?? [], orders: st?.orders ?? [] };
    });
  }
  equity() {
    let sum = 0;
    for (const c of this.clients.values()) sum += c.state()?.equityUsd ?? 0;
    return sum;
  }
  day() {
    // Each venue is measured against its own first equity of the day (venue_days, kept by the tick). A venue connected
    // at noon starts from its noon equity, and one that drops out keeps the loss it had: neither moves the total.
    const d = today();
    const rows = all<{ start_equity: number; equity: number; transfers: number; start_collateral: number | null; collateral: number | null }>(
      'select start_equity, equity, transfers, start_collateral, collateral from venue_days where user_id = ? and day = ?',
      this.user.id, d,
    );
    const equity = rows.length ? rows.reduce((n, r) => n + r.equity, 0) : this.equity();
    // Money moved in or out since then is not a result: it moves the start, not the loss. Nor is collateral other than
    // USD (SOL on deposit): it counts at today's price at both ends, so neither its price nor SOL moved in or out shows.
    const startEquity = rows.length ? rows.reduce((n, r) => n + r.start_equity + r.transfers + (r.collateral ?? 0) - (r.start_collateral ?? r.collateral ?? 0), 0) : equity;
    return { day: d, startEquity, equity, lossUsd: Math.max(0, startEquity - equity), limitUsd: this.settings().dailyLossUsd };
  }
  /** Net size each running plan holds per venue and market, from its own fills: who manages which part of a position. */
  private planHoldings() {
    return all<{ id: number; kind: 'agent' | 'pair' | 'twap'; venue: Venue; sym: string; size: number }>(
      `select p.id, p.kind, f.venue, f.sym, sum(case when f.side = 'buy' then f.size else -f.size end) size
       from fills f join orders o on o.id = f.order_id join plans p on p.id = o.plan_id
       where o.user_id = ? and p.status != 'done' group by p.id, f.venue, f.sym`,
      this.user.id,
    ).filter((h) => Math.abs(h.size) > 1e-9);
  }

  account() {
    const venues = this.venuesView();
    const holdings = this.planHoldings();
    const syms = [...new Set(venues.flatMap((v) => v.positions.map((p) => p.sym)))];
    const positions = syms.map((sym) => {
      const legs = venues.flatMap((v) =>
        v.positions
          .filter((p) => p.sym === sym)
          .map((p) => {
            const mark = midOf(this.feed(v.venue), sym);
            const plans = holdings.filter((h) => h.venue === v.venue && h.sym === sym).map(({ id, kind, size }) => ({ id, kind, size }));
            return { venue: v.venue, size: p.size, entryPrice: p.entryPrice, mark, pnlUsd: mark === null ? null : p.size * (mark - p.entryPrice), plans };
          }),
      );
      return { sym, net: legs.reduce((n, l) => n + l.size, 0), gross: legs.reduce((n, l) => n + Math.abs(l.size), 0), mark: legs[0]?.mark ?? null, legs };
    });
    const s = this.settings();
    return {
      wallet: this.user.wallet.startsWith('guest:') ? null : this.user.wallet,
      mode: config.mode,
      venues,
      positions,
      equityUsd: this.equity(),
      day: this.day(),
      killed: s.killed,
      settings: s,
      paperBalanceUsd: config.mode === 'paper' ? config.paperBalanceUsd : null,
    };
  }

  // ── orders ─────────────────────────────────────────────────────────────────
  private rateLimit() {
    const now = Date.now();
    this.orderTimes = this.orderTimes.filter((t) => now - t < 60_000);
    if (this.orderTimes.length >= 120) throw new RateLimited('Too many orders. Wait a minute.');
    this.orderTimes.push(now);
  }

  private bookAge(v: Venue, sym: string) {
    const f = this.feed(v);
    const b = f.book(sym);
    return b && f.live() ? Date.now() - b.at : null;
  }

  /** Place one order: route or pin, gate, journal, send. Risk refusals throw RiskError and leave no row. */
  async order(o: OrderInput, source: Source = 'manual', planId: number | null = null): Promise<OrderRecord> {
    if (source === 'manual') this.rateLimit();
    const type = o.type ?? 'market';
    const settings = this.settings();
    const slippageBps = o.slippageBps ?? settings.slippageBps;
    const leverage = o.leverage ?? settings.leverage;
    if (slippageBps > 300) throw new RiskError('Slippage above 3% is refused.', 'slippageBps');
    const size = o.size ?? (o.notionalUsd ? sizeForUsd(this.allFeeds(), o.sym, o.notionalUsd) : null);
    if (size === null) throw new RiskError("Waiting for the venues' market data…");
    if (!(size > 0)) throw new RiskError('Size must be above zero.', 'size');

    // Limit orders rest on Pacifica (Phoenix documents no limit orders by the position authority).
    let venue: Venue | 'auto' = type === 'limit' ? 'pacifica' : o.venue;
    if (venue !== 'auto' && !this.clients.has(venue)) {
      throw new RiskError(`${NAMES[venue]} is not connected. Connect it on the Venues page.`, 'venue');
    }
    if (this.clients.size === 0) throw new RiskError('Connect Pacifica and Phoenix on the Venues page first.', 'venue');

    // The Kill closes on the last book it has, however old: waiting for fresh prices would leave the position open,
    // and the price limit each venue enforces still bounds the fill.
    const emergency = source === 'kill';
    let r: Route | null = null;
    let price: number;
    if (type === 'market') {
      // A venue whose booked fills disagree with its position opens nothing: an automatic route goes to the other one.
      const doubt = (v: Venue) => !emergency && !o.reduceOnly && this.journalDoubt(v, o.sym);
      const books = routableBooks(this.allFeeds(), o.sym, (v, live) => (live || emergency) && this.clients.has(v) && (venue === 'auto' || v === venue) && (venue !== 'auto' || !doubt(v)));
      if (venue !== 'auto' && !books.find((b) => b.venue === venue)?.tradable) {
        throw new RiskError(`${NAMES[venue]}'s prices are stale; Flume does not trade on old data.`, 'venue');
      }
      r = route(o.sym, o.side, size, books, slippageBps);
      const q = r.quotes.find((x) => x.venue === r!.chosen);
      if (!r.chosen || !q?.avgPrice) {
        throw new RiskError(`No connected venue can fill ${fmt(size)} ${o.sym} within ${slippageBps} bps right now.`, 'size');
      }
      venue = r.chosen;
      price = q.avgPrice;
    } else {
      if (!(o.price! > 0)) throw new RiskError('Give a limit price above zero.', 'price');
      price = o.price!;
    }
    const v = venue as Venue;
    if (!o.reduceOnly && !emergency && this.journalDoubt(v, o.sym)) {
      throw new RiskError(`Flume's booked ${o.sym} fills on ${NAMES[v]} disagree with the position ${NAMES[v]} reports; Flume opens nothing there until they agree.`, 'venue');
    }
    const client = this.clients.get(v)!;
    const st = client.state();
    if (!o.reduceOnly && (!st || Date.now() - st.at > STALE_ACCOUNT_MS)) {
      throw new RiskError(`${NAMES[v]} has not reported your account for a while; Flume opens nothing on old balances.`, 'venue');
    }
    const notionalUsd = size * price;
    const mid = midOf(this.feed(v), o.sym);

    // Orders on their way that the venue's last account state cannot show yet (a live state is a REST snapshot up to
    // 5 s old): still sending or unknown, or journaled after that snapshot.
    const flying = all<{ venue: Venue; sym: string; side: Side; size: number; status: string; created_at: number }>(
      "select venue, sym, side, size, status, created_at from orders where user_id = ? and reduce_only = 0 and status in ('sending', 'unknown', 'sent', 'resting', 'filled') and created_at > ?",
      this.user.id, Date.now() - 120_000,
    ).filter((x) => x.status === 'sending' || x.status === 'unknown' || x.created_at > (this.clients.get(x.venue)?.state()?.at ?? 0));
    // Gross position in this market across both venues after the order, at mid, as if every order on the same side
    // that rests on the venue or is on its way fills too.
    const dir = o.side === 'buy' ? 1 : -1;
    let grossAfter = 0;
    for (const [cv, c] of this.clients) {
      const pos = c.state()?.positions.find((p) => p.sym === o.sym)?.size ?? 0;
      const resting = (c.state()?.orders ?? []).filter((x) => x.sym === o.sym && x.side === o.side && !x.reduceOnly).reduce((n, x) => n + x.size - x.filled, 0);
      const sending = flying.filter((x) => x.venue === cv && x.sym === o.sym && x.side === o.side).reduce((n, x) => n + x.size, 0);
      const after = pos + dir * (resting + sending + (cv === v ? size : 0));
      grossAfter += Math.abs(after) * (midOf(this.feed(cv), o.sym) ?? price);
    }
    // Margin those orders on their way will hold on this venue (resting orders the venue already holds margin for).
    const flyingMargin = flying.filter((x) => x.venue === v).reduce((n, x) => n + x.size * (midOf(this.feed(v), x.sym) ?? 0), 0) / leverage;

    gate({
      size,
      notionalUsd,
      reduceOnly: !!o.reduceOnly,
      bookAgeMs: emergency ? 0 : this.bookAge(v, o.sym),
      settings: { ...settings, leverage },
      lossTodayUsd: this.day().lossUsd,
      grossAfterUsd: grossAfter,
      sym: o.sym,
      limitPrice: type === 'limit' ? price : undefined,
      venueMid: mid,
      slippageBps,
      availableUsd: st ? st.availableUsd - flyingMargin : null,
    });

    // Journal first: route, then the order as `sending`, then the venue's answer.
    const id = randomUUID();
    const now = Date.now();
    const routeId = r
      ? Number(
          run(
            'insert into routes (user_id, at, sym, side, size, chosen, pinned, saved_bps, quotes) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            this.user.id, r.at, r.sym, r.side, r.size, r.chosen, o.venue === 'auto' ? null : v, r.savedBps, JSON.stringify(r.quotes),
          ).lastInsertRowid,
        )
      : null;
    run(
      `insert into orders (id, user_id, venue, sym, side, size, kind, price, reduce_only, source, plan_id, route_id, venue_ref, status, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`,
      id, this.user.id, v, o.sym, o.side, size, type, type === 'limit' ? price : null, o.reduceOnly ? 1 : 0, source, planId, routeId, id, now, now,
    );
    const record: OrderRecord = { id, venue: v, sym: o.sym, side: o.side, size, type, price: type === 'limit' ? price : null, status: 'sent', ref: null, route: r };
    let left = false; // the venue client names the order just before it goes out
    try {
      const res = await client.place({
        sym: o.sym,
        side: o.side,
        size,
        type,
        price: type === 'limit' ? price : undefined,
        postOnly: type === 'limit' ? o.postOnly !== false : undefined,
        reduceOnly: !!o.reduceOnly,
        slippageBps,
        leverage,
        clientId: id,
        onRef: (ref) => {
          left = true;
          run('update orders set venue_ref = ? where id = ?', ref, id);
        },
      });
      record.ref = res.ref;
      // Paper fills before place() returns; a live fill usually lands later, and the ticket then shows the quote.
      const f = get<{ size: number | null; px: number | null }>('select sum(size) size, sum(size * price) / sum(size) px from fills where user_id = ? and order_id = ?', this.user.id, id)!;
      if (f.size && f.px) record.fill = { size: f.size, price: f.px };
      record.status = record.fill ? 'filled' : res.status;
      run("update orders set status = ?, venue_ref = coalesce(?, venue_ref), updated_at = ? where id = ? and status = 'sending'", res.status, res.ref, Date.now(), id);
    } catch (e) {
      // A refusal is final. A timeout or a lost answer after the order left is not (Pacifica aborts at 10 s, Phoenix
      // stops waiting at 45 s): the order is journaled as unknown, and a fill that already landed is never overwritten.
      const unknown = left && !(e instanceof VenueError && e.code !== 'unavailable');
      record.error = (e as Error).message;
      run("update orders set status = ?, error = ?, updated_at = ? where id = ? and status = 'sending'", unknown ? 'unknown' : 'rejected', record.error, Date.now(), id);
      record.status = get<{ status: OrderRecord['status'] }>('select status from orders where id = ?', id)!.status;
    }
    event(this.user.id, 'order', { id, venue: v, sym: o.sym, side: o.side, size, source, status: record.status, error: record.error });
    this.push('order', record);
    this.push('account', this.account());
    return record;
  }

  /** The venues' feeds, each fee raised by what this account adds to it (Pacifica's builder fee, once approved). */
  private allFeeds() {
    return VENUES.map((v) => {
      const f = this.feed(v);
      const extra = this.clients.get(v)?.feeBps ?? 0;
      if (!extra) return f;
      return { ...f, fees: (sym: string) => { const x = f.fees(sym); return x && { takerBps: x.takerBps + extra, makerBps: x.makerBps + extra }; } };
    });
  }
  /** The books this account's market orders route on: its own fees, and only venues it can trade on now. */
  books(sym: string) {
    return routableBooks(this.allFeeds(), sym, (v, live) => live && this.clients.has(v));
  }

  /** Journal a fill once; link it to the Flume order that caused it, else mark it external. */
  private onFill(f: VenueFill) {
    const order = f.orderRef
      ? get<{ id: string }>('select id from orders where user_id = ? and (id = ? or venue_ref = ?)', this.user.id, f.orderRef, f.orderRef)
      : undefined;
    const inserted = run(
      `insert into fills (id, user_id, venue, sym, side, size, price, fee, liquidity, order_id, external, ts)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict(id) do nothing`,
      f.id, this.user.id, f.venue, f.sym, f.side, f.size, f.price, f.fee, f.liquidity, order?.id ?? null, order ? 0 : 1, f.ts,
    ).changes;
    if (!inserted) return;
    if (order) run("update orders set status = 'filled', updated_at = ? where id = ?", Date.now(), order.id);
    for (const cb of this.fillListeners) cb(order?.id ?? null, f);
    this.push('fill', { id: f.id, venue: f.venue, sym: f.sym, side: f.side, size: f.size, price: f.price, fee: f.fee, liquidity: f.liquidity, orderId: order?.id ?? null, external: order ? 0 : 1, ts: f.ts });
  }

  /**
   * Hand a plan's stop and target to the venue, which fires them itself while Flume is down. Both are journaled as the
   * plan's orders first, so the fill of whichever fires reaches the plan like any of its own.
   */
  async placeStops(planId: number, v: Venue, r: StopRequest) {
    const c = this.clients.get(v);
    if (!c?.setStops) throw new RiskError(`${NAMES[v]} does not hold stops for Flume yet.`);
    const now = Date.now();
    const legs = ([[r.tpId, r.tp], [r.slId, r.sl]] as const).filter(([, px]) => px !== null);
    for (const [id, px] of legs) {
      run(
        `insert into orders (id, user_id, venue, sym, side, size, kind, price, reduce_only, source, plan_id, venue_ref, status, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, 'stop', ?, 1, 'agent', ?, ?, 'sending', ?, ?)`,
        id, this.user.id, v, r.sym, r.side, r.size, px, planId, id, now, now,
      );
    }
    const ids = legs.map(([id]) => id);
    const mark = (status: string, error: string | null) =>
      run(`update orders set status = ?, error = ?, updated_at = ? where user_id = ? and status = 'sending' and id in (${ids.map(() => '?').join(',')})`, status, error, Date.now(), this.user.id, ...ids);
    try {
      await c.setStops(r);
      mark('resting', null);
    } catch (e) {
      mark('rejected', (e as Error).message);
      throw e;
    }
    event(this.user.id, 'stops', { venue: v, sym: r.sym, tp: r.tp, sl: r.sl, planId });
    this.push('account', this.account());
  }

  /** Take back a plan's stops: one that fired, or that the venue dropped with the position, is simply gone. */
  async cancelStops(v: Venue, sym: string, ids: string[]) {
    const c = this.clients.get(v);
    for (const id of ids) {
      await c?.cancelStop?.(sym, id).catch(() => {});
      run("update orders set status = 'cancelled', updated_at = ? where user_id = ? and id = ? and status in ('resting', 'sending')", Date.now(), this.user.id, id);
    }
    this.push('account', this.account());
  }

  /** Close a market on one venue or every venue with reduce-only market orders. Allowed during a Kill. */
  async close(sym: string, venue?: Venue, source: Source = 'manual', slippageBps?: number) {
    const out: OrderRecord[] = [];
    for (const [v, c] of this.clients) {
      if (venue && v !== venue) continue;
      // A size the visible book cannot take whole within the slippage (Pacifica shows ten levels) goes out in parts:
      // what fills now, then the rest on the next book, up to four orders. Reduce-only: no part can open the other side.
      for (let part = 0; part < 4; part++) {
        const pos = c.state()?.positions.find((p) => p.sym === sym);
        if (!pos || pos.size === 0) break;
        const side = pos.size > 0 ? 'sell' : 'buy';
        const whole = Math.abs(pos.size);
        const q = route(sym, side, whole, routableBooks(this.allFeeds(), sym, () => true), slippageBps ?? this.settings().slippageBps).quotes.find((x) => x.venue === v);
        const size = q && !q.complete && q.fillable > 0 ? q.fillable : whole;
        try {
          const o = await this.order({ sym, side, size, reduceOnly: true, venue: v, slippageBps }, source);
          out.push(o);
          if (o.status === 'rejected' || size === whole) break;
        } catch (e) {
          out.push({ id: randomUUID(), venue: v, sym, side, size, type: 'market', price: null, status: 'rejected', ref: null, error: (e as Error).message });
          break;
        }
        await c.refresh().catch(() => {});
      }
    }
    return out;
  }

  async cancelOrder(venue: Venue, ref: string) {
    const c = this.clients.get(venue);
    const o = c?.state()?.orders.find((x) => x.ref === ref);
    if (!c || !o) throw new RiskError('That order is no longer open.');
    await c.cancel(o.sym, ref);
    run("update orders set status = 'cancelled', updated_at = ? where user_id = ? and (id = ? or venue_ref = ?) and status = 'resting'", Date.now(), this.user.id, ref, ref);
    this.push('account', this.account());
  }

  // ── Kill & Resume (Blueprint §11.4) ────────────────────────────────────────
  private killing = false;
  private killTriedAt = 0;
  /** Stop the plans, cancel every order, close every position. Positions that stay open are tried again by the tick. */
  async kill(reason: string) {
    if (this.killing) return { results: [] as { venue: Venue; ok: boolean; error?: string }[] };
    this.killing = true;
    try {
      this.stopPlans('killed');
      const before = this.settings().killed;
      const killed: NonNullable<Killed> = before ?? { reason, at: Date.now() }; // a retry keeps the first Kill's reason and time
      if (!before) this.saveSettings({ killed });
      const rounds: Record<Venue, number> = { pacifica: 3, phoenix: 6 };
      const out = await Promise.all(
        [...this.clients].map(async ([v, c]) => {
          // The cancels run beside the closes: one that fails or hangs (a Phoenix transaction can take 45 s) must
          // not keep a position open.
          const cancel = c.cancelAll().then(
            () => {
              this.dropResting(v);
              return null;
            },
            (e: Error) => `orders not cancelled (${e.message})`,
          );
          for (let round = 0; round < rounds[v]; round++) {
            const open = c.state()?.positions.filter((p) => p.size !== 0) ?? [];
            if (!open.length) break;
            for (const p of open) await this.close(p.sym, v, 'kill', 150);
            await c.refresh().catch(() => {});
          }
          const left = c.state()?.positions.filter((p) => p.size !== 0) ?? [];
          const errors = [left.length ? `${left.map((p) => p.sym).join(', ')} still open` : null, await cancel].filter(Boolean);
          return { venue: v, ok: !errors.length, left: left.length > 0, ...(errors.length ? { error: errors.join('; ') } : {}) };
        }),
      );
      // A venue whose key failed to connect: Flume can neither see nor close what it holds there. It counts as not
      // closed, and the Kill stays pending so the tick tries again once the venue reconnects.
      for (const v of this.blind()) out.push({ venue: v, ok: false, left: true, error: `not connected (${this.venueState.get(v)!.message}); its orders and positions were not closed` });
      const pending = out.some((r) => r.left);
      const results = out.map(({ left: _, ...r }) => r);
      this.saveSettings({ killed: { ...killed, pending } });
      if (!before || !pending) {
        const failed = results.filter((r) => !r.ok).map((r) => `${NAMES[r.venue]}: ${r.error}`).join('; ');
        const outside = [...this.clients].flatMap(([v, c]) => (c.state()?.unmanaged ?? []).map((p) => `${NAMES[v]} ${p.sym} ${Number(p.size.toPrecision(6))}`)).join(', ');
        const text = (before ? `Kill (${killed.reason}) finished: every position is closed now.` : `Kill (${reason}). ${failed ? `${failed}.${pending ? ' Trying again every 15 s.' : ''}` : 'Orders cancelled, positions closed.'}`) +
          (outside ? ` Left open on isolated subaccounts Flume cannot close: ${outside}. Close them on the venue.` : '');
        alert(this.user.id, 'killed', text, { reason: killed.reason, results });
        this.push('killed', { reason: killed.reason, at: killed.at, results });
      }
      this.push('account', this.account());
      return { results };
    } finally {
      this.killing = false;
      this.killTriedAt = Date.now();
    }
  }
  private transfersAt = new Map<Venue, number>();
  /** Deposits and withdrawals on each venue since its first equity of the day, from the venue's own records, when the
   *  last figure is older than `maxAgeMs`. A venue that does not answer keeps its last figure. */
  private async syncTransfers(maxAgeMs: number) {
    const d = today();
    await Promise.all(
      [...this.clients].map(async ([v, c]) => {
        if (!c.transfers || Date.now() - (this.transfersAt.get(v) ?? 0) < maxAgeMs) return;
        const row = get<{ started_at: number | null }>('select started_at from venue_days where user_id = ? and day = ? and venue = ?', this.user.id, d, v);
        if (!row) return;
        this.transfersAt.set(v, Date.now());
        try {
          const usd = await c.transfers(row.started_at ?? Date.parse(`${d}T00:00:00Z`));
          if (Number.isFinite(usd)) run('update venue_days set transfers = ? where user_id = ? and day = ? and venue = ?', usd, this.user.id, d, v);
        } catch {}
      }),
    );
  }
  /** Venues with a key that did not connect: what they hold is unknown. */
  private blind() {
    return VENUES.filter((v) => !this.clients.has(v) && this.venueState.get(v)!.state === 'error');
  }
  /** The venue holds none of this user's resting orders any more (cancelled, or a paper account rebuilt): the journal says so. */
  private dropResting(v: Venue) {
    run("update orders set status = 'cancelled', updated_at = ? where user_id = ? and venue = ? and status = 'resting'", Date.now(), this.user.id, v);
  }
  resume() {
    // A Kill still closing would set the stop again when it finishes.
    if (this.killing) throw new RiskError('The Kill is still closing positions. Resume once it is done.');
    // Resuming over the limit would only be Killed again on the next tick.
    const d = this.day();
    if (d.lossUsd >= d.limitUsd) {
      throw new RiskError(`Today's loss is ${fmt(d.lossUsd)} USD, at or over your ${fmt(d.limitUsd)} USD daily limit. Raise the limit to resume, or wait for 00:00 UTC.`, 'dailyLossUsd');
    }
    this.saveSettings({ killed: null });
    event(this.user.id, 'resumed');
    this.push('account', this.account());
    return this.account();
  }

  // ── every tick: reconnect, refresh, daily loss, Kill retries, stale-data Kill, push ─────────────────────
  private async tick() {
    // A venue that failed to connect (its API was down when the session started) is tried again every 30 s.
    for (const v of VENUES) {
      if (this.venueState.get(v)!.state === 'error' && !this.clients.has(v) && Date.now() - (this.connectTriedAt.get(v) ?? 0) >= 30_000) await this.connectVenue(v);
    }
    await Promise.all([...this.clients.values()].map((c) => c.refresh().catch(() => {})));
    if (!this.clients.size) return;
    const now = Date.now();
    const d = today();
    for (const [v, c] of this.clients) {
      const st = c.state();
      if (!st) continue;
      // A missing or zero equity (an answer without the field) is no reading: it would count the whole account as lost.
      // Paper values a position at its entry price until the venue's book arrives: no day row from that either, or the
      // first tick after a restart across midnight would start the day at entry prices (a phantom loss once the books come).
      // Collateral that cannot be valued (no price for it) is no reading either.
      const collateral = st.collateralUsd === undefined ? 0 : st.collateralUsd;
      if (st.equityUsd > 0 && collateral !== null && st.positions.every((p) => midOf(this.feed(v), p.sym) !== null)) {
        run(
          `insert into venue_days (user_id, day, venue, start_equity, equity, started_at, start_collateral, collateral) values (?, ?, ?, ?, ?, ?, ?, ?)
           on conflict(user_id, day, venue) do update set equity = excluded.equity, collateral = excluded.collateral, start_collateral = coalesce(start_collateral, excluded.collateral)`,
          this.user.id, d, v, st.equityUsd, st.equityUsd, st.at, collateral, collateral,
        );
      }
      // Positions the venue shows outside the account Flume trades: said once, and again whenever they change.
      const outside = (st.unmanaged ?? []).map((p) => `${p.sym} ${Number(p.size.toPrecision(6))}`).sort().join(', ');
      if (outside !== (this.outsideSaid.get(v) ?? '')) {
        this.outsideSaid.set(v, outside);
        if (outside) alert(this.user.id, 'unmanaged', `${NAMES[v]} shows ${outside} on an isolated subaccount. Flume cannot trade or close it, the Kill included: close it on ${NAMES[v]} itself.`, { venue: v, positions: st.unmanaged });
      }
      // An account the venue has stopped reporting: say so, once, and say when it is back.
      const vs = this.venueState.get(v)!;
      const silent = now - st.at > STALE_ACCOUNT_MS;
      if (silent && vs.state === 'connected') {
        this.venueState.set(v, { state: 'error', message: `${NAMES[v]} has not answered since ${new Date(st.at).toISOString().slice(11, 19)} UTC; the balances shown are old.` });
        alert(this.user.id, 'venue_down', `${NAMES[v]} stopped reporting the account; nothing new opens there until it answers.`, { venue: v });
      } else if (!silent && vs.state === 'error') this.venueState.set(v, { state: 'connected', message: null });
    }
    // A withdrawal is not a loss. The venues' records cost rate limit (Pacifica: about 9 of 100 credits a minute), so
    // they are read every 5 minutes, every minute near the limit, and fresh before a daily-loss Kill.
    await this.syncTransfers(300_000);
    let day = this.day();
    const s = this.settings();
    if (day.lossUsd >= 0.7 * s.dailyLossUsd) {
      await this.syncTransfers(!s.killed && day.lossUsd >= s.dailyLossUsd ? 0 : 60_000);
      day = this.day();
    }
    const exposed = this.blind().length > 0 || [...this.clients.values()].some((c) => (c.state()?.positions ?? []).some((p) => p.size !== 0));
    if (!s.killed && day.lossUsd >= s.dailyLossUsd) void this.kill('daily_loss');
    else if (day.lossUsd >= 0.7 * s.dailyLossUsd && this.warnedDay !== d) {
      this.warnedDay = d;
      event(this.user.id, 'loss_warning', { lossUsd: day.lossUsd, limitUsd: s.dailyLossUsd });
      this.push('warning', { message: `Today's loss is ${fmt(day.lossUsd)} USD, 70% of your ${fmt(s.dailyLossUsd)} USD limit.` });
    }
    // A Kill that left positions open is tried again every 15 s until they are closed. For two minutes after any
    // Kill the same holds, for the order that was already on its way out when the Kill landed.
    if (s.killed && exposed && (s.killed.pending || now - s.killed.at < 120_000)) {
      if (!this.killing && now - this.killTriedAt >= 15_000) void this.kill(s.killed.reason);
    } else if (s.killed?.pending && !this.killing) this.saveSettings({ killed: { ...s.killed, pending: false } });
    // A venue where the user is exposed whose feed stays silent past 15 s + 30 s triggers the Kill.
    for (const [v, c] of this.clients) {
      const open = (c.state()?.positions ?? []).some((p) => p.size !== 0);
      if (!open || this.feed(v).live()) {
        this.silentSince.delete(v);
        continue;
      }
      const since = this.silentSince.get(v) ?? now;
      this.silentSince.set(v, since);
      if (!s.killed && now - since > 30_000) void this.kill(`stale_data:${v}`);
    }
    this.checkJournal(now);
    this.push('account', this.account());
  }

  /**
   * What a venue held before Flume's journal began is a fixed offset between its position and the fills Flume booked.
   * When that offset moves, a fill was booked wrong or not at all (Phoenix fills were once booked 100 times too small,
   * and a pair plan bought its leg twice on them): every plan size read from the journal is then false. Only the
   * markets Flume trades are checked. An offset is adopted once it has held for 30 s with no Flume order in the last
   * 30 s: a fill trails its position by seconds (Phoenix: up to about 15), and an offset taken in between would be off.
   * A fill trails here too, so disagreement worth $1 counts only after 20 s (nothing new opens there), and after 90 s
   * the Kill closes on the venues' own positions.
   */
  private checkJournal(now: number) {
    for (const [v, c] of this.clients) {
      const st = c.state();
      if (!st || now - st.at > STALE_ACCOUNT_MS) {
        // No reading: what was disagreeing is timed again from the next fresh one, which may not hold the fills yet.
        for (const k of this.mismatchSince.keys()) if (k.startsWith(`${v}:`)) this.mismatchSince.delete(k);
        continue;
      }
      const booked = all<{ sym: string; net: number }>("select sym, sum(case side when 'buy' then size else -size end) net from fills where user_id = ? and venue = ? group by sym", this.user.id, v);
      const quiet = !get("select 1 from orders where user_id = ? and venue = ? and kind != 'stop' and created_at > ?", this.user.id, v, now - 30_000);
      for (const sym of config.markets) {
        const key = `${v}:${sym}`;
        const pos = st.positions.find((p) => p.sym === sym);
        const offset = (pos?.size ?? 0) - (booked.find((b) => b.sym === sym)?.net ?? 0);
        const px = midOf(this.feed(v), sym) ?? pos?.entryPrice ?? 0;
        const same = (a: number | undefined) => a !== undefined && Math.abs(offset - a) * px < 1;
        const base = this.offsets.get(key);
        if (base === undefined) {
          const seen = this.offsetSeen.get(key);
          if (!seen || !same(seen.offset)) this.offsetSeen.set(key, { offset, since: now });
          else if (quiet && now - seen.since >= 30_000) this.offsets.set(key, offset);
          continue;
        }
        if (same(base)) {
          this.mismatchSince.delete(key);
          continue;
        }
        const since = this.mismatchSince.get(key) ?? now;
        this.mismatchSince.set(key, since);
        if (now - since < 90_000 || this.settings().killed) continue;
        const held = pos?.size ?? 0;
        const sig = (n: number) => Number(n.toPrecision(6));
        alert(this.user.id, 'journal_mismatch', `${NAMES[v]} reports a ${sym} position of ${sig(held)}; the fills Flume booked there account for ${sig(held - (offset - base))}. Kill: Flume closes on ${NAMES[v]}'s own positions.`, { venue: v, sym, position: held, offset, base });
        // Every offset is taken afresh once the Kill's own orders are 30 s old: one bad booking is not Killed twice.
        for (const x of VENUES) this.forgetJournal(x);
        void this.kill(`journal_mismatch:${v}`);
      }
    }
  }
  private forgetJournal(v: Venue) {
    for (const m of [this.offsets, this.offsetSeen, this.mismatchSince]) for (const k of [...m.keys()]) if (k.startsWith(`${v}:`)) m.delete(k);
  }
  /** The fills booked for `sym` on `v` have disagreed with its position for 20 s: nothing new opens there. */
  journalDoubt(v: Venue, sym: string) {
    const since = this.mismatchSince.get(`${v}:${sym}`);
    return since !== undefined && Date.now() - since >= 20_000;
  }

  // ── history (05-API §A.9) ──────────────────────────────────────────────────
  history(kind: 'orders' | 'fills' | 'routes' | 'events', limit: number) {
    const uid = this.user.id;
    if (kind === 'orders') return all('select * from orders where user_id = ? order by created_at desc limit ?', uid, limit);
    if (kind === 'fills') return all('select * from fills where user_id = ? order by ts desc limit ?', uid, limit);
    if (kind === 'routes') {
      // With the order's status: a route the venue then refused saved nothing.
      return all<{ quotes: string }>('select r.*, o.status from routes r left join orders o on o.route_id = r.id where r.user_id = ? order by r.id desc limit ?', uid, limit).map((r) => ({ ...r, quotes: JSON.parse(r.quotes) }));
    }
    return all<{ detail: string }>('select * from events where user_id = ? order by id desc limit ?', uid, limit).map((e) => ({ ...e, detail: JSON.parse(e.detail) }));
  }

  /** Paper only: both venues back to the starting balance, no positions, no resting orders. */
  async resetPaper() {
    run('delete from paper_accounts where user_id = ?', this.user.id);
    run('delete from venue_days where user_id = ?', this.user.id);
    for (const v of VENUES) await this.connectVenue(v);
    this.push('account', this.account());
    return this.account();
  }
}

export const STALE_BOOK_MS = STALE_MS;

export type Account = ReturnType<Session['account']>;
export type FillRow = { id: string; venue: Venue; sym: string; side: Side; size: number; price: number; fee: number; liquidity: 'maker' | 'taker' | null; order_id: string | null; external: number; ts: number };
export type OrderRow = { id: string; venue: Venue; sym: string; side: Side; size: number; kind: 'market' | 'limit' | 'stop'; price: number | null; reduce_only: number; source: Source; plan_id: number | null; status: string; error: string | null; created_at: number };
export type RouteRow = { id: number; at: number; sym: string; side: Side; size: number; chosen: Venue | null; pinned: Venue | null; saved_bps: number | null; quotes: Route['quotes']; status: string | null };
export type EventRow = { id: number; kind: string; detail: Record<string, unknown>; at: number };

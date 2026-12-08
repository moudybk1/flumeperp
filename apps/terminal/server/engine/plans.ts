// Plans (Blueprint §11.5–11.6): TWAP, delta-neutral pairs and agents. Each plan is a row in `plans` whose
// state is rewritten on every change, so a restart resumes it from the last saved state.
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { alert, all, event, get, run } from '../db.ts';
import { midOf } from './markets.ts';
import { RiskError } from './risk.ts';
import { NAMES, VENUES, type Session } from './session.ts';
import { atr, chart, govern, MAX_BARS, MIN_TARGET_FEES, marketRead, scalpExits, scalpSignal, trendOf, withMarket, DIP_ATR, type Bias, type Frame, type Insight, type Review, type Trend } from './agent.ts';
import { INTERVALS } from '../venues/feed.ts';
import type { Side, Venue } from './router.ts';
import type { MarketFeed } from '../venues/feed.ts';

export type TwapInput = { sym: string; side: Side; notionalUsd: number; slices: number; durationMin: number; venue: Venue | 'auto'; slippageBps?: number; leverage?: number };
export type TwapState = { slicesDone: number; sentUsd: number; filled: number; cost: number; errors: string[]; everyMs: number; nextAt: number; failures: number };
export type PairInput = { sym: string; longVenue: Venue; shortVenue: Venue; notionalUsd: number; slices: number; intervalSec: number; stopLossUsd: number; takeProfitUsd: number; leverage?: number };
type Leg = { venue: Venue; side: Side; sent: number; filled: number; closed: number; cost: number; closedCost: number; fees: number; failures: number };
export type PairState = {
  phase: 'opening' | 'open' | 'closing';
  slicesDone: number;
  targetSize: number;
  refPrice: number;
  legs: { long: Leg; short: Leg };
  pnlUsd: number;
  fundingHourlyUsd: number;
  fundingUsd?: number; // live: funding booked so far, from the hourly rates
  fundedAt?: number;
  errors: string[];
  nextAt: number;
  sentAt: number | null;
  closeReason: string | null;
  closeSentAt: number | null;
  closeTries: number;
  lostAt?: number | null; // open: since when a venue has shown one leg gone
};
// Agent (Agentic Trade, after Monday's): a scalping session on the user's long or short bias. Code reads the trend and
// picks every entry and exit; the model sums up the charts before it starts and governs the size as it runs.
export type AgentInput = { sym: string; bias: Bias; frame: Frame; sizeUsd: number; lossLimitUsd: number; profitTargetUsd: number; hours: number; venue: Venue | 'auto'; leverage?: number };
type Scalp = {
  side: Side; entry: number; tp: number; sl: number; why: string; sentAt: number; filledAt: number | null; entryPnl: number; exitBy: string | null;
  /** The stop and target resting on the venue (their Flume order ids), once placed. */
  stops?: { venue: Venue; tp: string; sl: string } | null;
  stopTries?: number;
  stopTriedAt?: number;
  /** When the price first reached the stop or target while the venue holds them: it gets 10 s to close first. */
  crossedAt?: number | null;
};
export type AgentState = {
  phase: 'waiting' | 'holding' | 'closing';
  d1: Trend;
  h4: Trend;
  readAt: number;
  lastBarT: number;
  lastAtr: number | null;
  scalp: Scalp | null;
  scalps: number;
  wins: number;
  losses: number;
  pnlUsd: number;
  sizeMult: number;
  governedAt: number;
  governor: Review | null;
  note: string;
  log: { at: number; text: string }[];
  nextAt: number;
  cooldownUntil: number;
  ending: 'stop_loss' | 'take_profit' | 'expired' | 'stopped' | null;
  closeSentAt: number | null;
  closeTries: number;
};

type PlanRow = { id: number; user_id: number; kind: 'twap' | 'pair' | 'agent'; sym: string; input: string; state: string; status: string; outcome: string | null; created_at: number; ended_at: number | null };

export type PlanView = ReturnType<typeof view>;
const view = (r: PlanRow) => ({
  id: r.id,
  kind: r.kind,
  sym: r.sym,
  status: r.status,
  outcome: r.outcome,
  createdAt: r.created_at,
  endedAt: r.ended_at,
  input: JSON.parse(r.input),
  state: JSON.parse(r.state),
});

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const usd = (n: number) => `${n < 0 ? '−' : '+'}$${Math.abs(n).toFixed(2)}`;
const fmtPx = (p: number) => p.toLocaleString('en-US', { maximumFractionDigits: p >= 10_000 ? 1 : p >= 10 ? 2 : 4 });
const push = <T,>(list: T[], x: T) => [...list, x].slice(-10);
/** Pacifica's minimum order, the larger of the two venues': a slice under it is refused there. */
export const MIN_SLICE_USD = 10;
const sliceTooSmall = (usd: number) => new RiskError(`Each slice would be $${usd.toFixed(2)}, under the venues' $${MIN_SLICE_USD} minimum order. Use fewer slices or a bigger size.`, 'slices');
/** USD floored to a whole number of `lot` base units at `price`, as the venues floor an order's size. */
const onLot = (usd: number, price: number, lot: number) => (lot > 0 && price > 0 ? Math.floor(usd / price / lot + 1e-9) * lot * price : usd);

/**
 * One scalp's size: the governor's share of the size, capped so its stop loses at most what is left of the session's
 * loss limit, floored to the lot. `short` says what put it under the minimum order: the loss limit left ends the
 * session; the governor's cut (it may only shrink the size or pause) only skips the entry.
 */
export function scalpSize(o: { sizeUsd: number; sizeMult: number; lossLeftUsd: number; riskPerUnit: number; price: number; lot: number }) {
  const byLoss = onLot((o.lossLeftUsd / o.riskPerUnit) * o.price, o.price, o.lot);
  const notional = Math.min(onLot(o.sizeUsd * o.sizeMult, o.price, o.lot), byLoss);
  const short = notional >= MIN_SLICE_USD ? null : byLoss < MIN_SLICE_USD ? ('loss' as const) : ('size' as const);
  return { notional, short };
}

/** Plans for one session: start, cancel, run every second, follow the session's fills. */
export function plansFor(s: Session, feed: (v: Venue) => MarketFeed) {
  const uid = s.user.id;
  const busy = new Set<number>();
  const load = (id: number) => get<PlanRow>('select * from plans where id = ? and user_id = ?', id, uid);
  // A plan that is done stays done: a step that was mid-order when the Kill (or a cancel) ended the plan saves
  // nothing over it, so the plan cannot come back to life.
  const save = (id: number, state: object, status?: string, outcome?: string | null) => {
    const json = JSON.stringify(state);
    const changed = (
      status === 'done' ? run("update plans set state = ?, status = ?, outcome = ?, ended_at = ? where id = ? and status != 'done'", json, status, outcome ?? null, Date.now(), id)
      : status ? run("update plans set state = ?, status = ? where id = ? and status != 'done'", json, status, id)
      : run("update plans set state = ? where id = ? and status != 'done'", json, id)
    ).changes;
    if (!changed) return;
    s.push('plan', view(load(id)!));
    if (status === 'done') event(uid, 'plan_ended', { id, outcome });
  };
  /** Stop pressed while a step was mid-order: that step saves its own state over the request, so it is applied again at the next one. */
  const stopAsked = new Set<number>();

  /** The venue's own position in `sym`, signed; null while its account state is missing or older than 20 s. */
  const held = (v: Venue, sym: string) => {
    const a = s.clients.get(v)?.state();
    return a && Date.now() - a.at < 20_000 ? (a.positions.find((p) => p.sym === sym)?.size ?? 0) : null;
  };
  /** How much of a plan's signed open size the venue still holds to close: all of it while the venue's state is unknown. */
  const closable = (v: Venue, sym: string, open: number) => {
    const h = held(v, sym);
    return h === null ? Math.abs(open) : h * open > 0 ? Math.min(Math.abs(open), Math.abs(h)) : 0;
  };
  /** Close orders go out every 10 s, every 30 s after four tries, until the position is gone: a plan never walks away from one. */
  const closeDue = (st: { closeSentAt: number | null; closeTries: number }, now: number) => st.closeSentAt === null || now - st.closeSentAt >= (st.closeTries < 4 ? 10_000 : 30_000);
  /** Eight seconds after a close order the venue's own account can be believed over a journal that is missing a fill. */
  const settled = (st: { closeSentAt: number | null }, now: number) => st.closeSentAt !== null && now - st.closeSentAt >= 8_000;
  const stuck = (id: number, what: string) => alert(uid, 'close_stuck', `${what} has not closed after four tries. Flume keeps trying every 30 s; check the venues.`, { id });
  const running = () => all<PlanRow>("select * from plans where user_id = ? and status != 'done'", uid);
  /** An order of this plan whose outcome is not in yet: on its way, unknown, or taken without a fill so far. Two minutes bound a Phoenix transaction. */
  const inDoubt = (id: number) => !!get("select 1 from orders where user_id = ? and plan_id = ? and status in ('sending', 'sent', 'unknown') and created_at > ?", uid, id, Date.now() - 120_000);

  // A plan's fills are read back from the journal (orders.plan_id), so nothing is lost when a fill
  // lands while its order is still being placed, and a restart counts them again.
  const sums = (planId: number, venue?: Venue) =>
    all<{ side: Side; size: number; cost: number; fee: number }>(
      `select f.side, sum(f.size) size, sum(f.size * f.price) cost, sum(f.fee) fee from fills f join orders o on o.id = f.order_id
       where o.user_id = ? and o.plan_id = ? ${venue ? 'and f.venue = ?' : ''} group by f.side`,
      ...(venue ? [uid, planId, venue] : [uid, planId]),
    );
  function recountPair(id: number, st: PairState) {
    for (const leg of [st.legs.long, st.legs.short]) {
      const rows = sums(id, leg.venue);
      const open = rows.find((x) => x.side === leg.side);
      const shut = rows.find((x) => x.side !== leg.side);
      leg.filled = open?.size ?? 0;
      leg.cost = open?.cost ?? 0;
      leg.closed = shut?.size ?? 0;
      leg.closedCost = shut?.cost ?? 0;
      leg.fees = rows.reduce((n, x) => n + x.fee, 0);
    }
  }
  function recountTwap(id: number, st: TwapState) {
    const rows = sums(id);
    st.filled = rows.reduce((n, x) => n + x.size, 0);
    st.cost = rows.reduce((n, x) => n + x.cost, 0);
  }

  // ── TWAP ───────────────────────────────────────────────────────────────────
  async function stepTwap(r: PlanRow) {
    const input: TwapInput = JSON.parse(r.input);
    const st: TwapState = JSON.parse(r.state);
    if (Date.now() < st.nextAt) return;
    const sliceUsd = input.notionalUsd / input.slices;
    try {
      const o = await s.order({ sym: input.sym, side: input.side, notionalUsd: sliceUsd, venue: input.venue, slippageBps: input.slippageBps, leverage: input.leverage }, 'twap', r.id);
      if (o.status === 'rejected') throw new Error(o.error ?? 'refused by the venue');
      st.sentUsd += sliceUsd;
    } catch (e) {
      st.failures++;
      st.errors = push(st.errors, `Slice ${st.slicesDone + 1}: ${errText(e)}`);
    }
    st.slicesDone++;
    st.nextAt = Date.now() + st.everyMs;
    recountTwap(r.id, st);
    if (st.failures >= 3 && st.sentUsd === 0) return save(r.id, st, 'done', 'failed');
    if (st.slicesDone >= input.slices) return save(r.id, st, 'done', st.sentUsd > 0 ? 'completed' : 'failed');
    save(r.id, st);
  }

  // ── Pair ───────────────────────────────────────────────────────────────────
  const mid = (v: Venue, sym: string) => midOf(feed(v), sym);
  function pnl(input: PairInput, st: PairState) {
    const { long, short } = st.legs;
    const ml = mid(long.venue, input.sym);
    const ms = mid(short.venue, input.sym);
    const openL = long.filled - long.closed;
    const openS = short.filled - short.closed;
    const avgL = long.filled ? long.cost / long.filled : 0;
    const avgS = short.filled ? short.cost / short.filled : 0;
    // Cash flow, so what was closed counts too: each leg's sells less its buys, the open size at mid, less fees.
    const p = (long.closedCost ?? 0) - long.cost + openL * (ml ?? avgL) + short.cost - (short.closedCost ?? 0) - openS * (ms ?? avgS) - long.fees - short.fees;
    const rate = (v: Venue) => feed(v).ticker(input.sym)?.fundingHourly ?? 0;
    const matched = Math.min(openL, openS) * ((ml ?? 0) + (ms ?? 0)) / 2;
    // Live venues charge funding every hour and Flume reads only the rates: the last hourly figure is booked as time
    // passes, so the stop loss sees what funding cost. Paper accounts charge none.
    const now = Date.now();
    if (config.mode === 'live') st.fundingUsd = (st.fundingUsd ?? 0) + (st.fundingHourlyUsd * (now - (st.fundedAt ?? now))) / 3_600_000;
    st.fundedAt = now;
    return { pnl: p + (st.fundingUsd ?? 0), funding: matched * (rate(short.venue) - rate(long.venue)) };
  }

  async function sendLeg(r: PlanRow, st: PairState, key: 'long' | 'short', size: number, reduceOnly: boolean, slippageBps?: number) {
    const input: PairInput = JSON.parse(r.input);
    const leg = st.legs[key];
    const side: Side = reduceOnly ? (leg.side === 'buy' ? 'sell' : 'buy') : leg.side;
    try {
      const o = await s.order({ sym: input.sym, side, size, venue: leg.venue, reduceOnly, slippageBps, leverage: input.leverage }, 'pair', r.id);
      if (o.status === 'rejected') throw new Error(o.error ?? 'refused by the venue');
      if (!reduceOnly) leg.sent += size;
      // No answer in time: counted as sent, since sending it again could fill it twice, and as a failure.
      if (o.status === 'unknown') throw new Error(`no answer in time, so Flume does not send it again (${o.error})`);
    } catch (e) {
      if (!reduceOnly) leg.failures++;
      st.errors = push(st.errors, `${NAMES[leg.venue]}: ${errText(e)}`);
    }
  }

  function startClose(st: PairState, reason: string) {
    st.phase = 'closing';
    st.closeReason = reason;
    st.closeSentAt = null;
    st.closeTries = 0;
  }

  async function stepPair(r: PlanRow) {
    const input: PairInput = JSON.parse(r.input);
    const st: PairState = JSON.parse(r.state);
    const now = Date.now();
    if (stopAsked.delete(r.id) && st.phase !== 'closing') {
      startClose(st, 'closed');
      st.nextAt = now;
    }
    if (now < st.nextAt) return;
    recountPair(r.id, st);
    const { long, short } = st.legs;
    // An order the venue answered late counts as refused, yet it can still fill: what filled was sent.
    for (const l of [long, short]) l.sent = Math.max(l.sent, l.filled);
    const open = (l: Leg) => (l.side === 'buy' ? 1 : -1) * (l.filled - l.closed); // signed, as the venue holds it
    const openUsd = (l: Leg) => Math.abs(open(l)) * (mid(l.venue, input.sym) ?? st.refPrice);

    if (st.phase === 'opening') {
      if (st.slicesDone < input.slices) {
        const slice = st.targetSize / input.slices;
        const boundary = Math.min(st.targetSize, slice * (st.slicesDone + 1));
        const want = (a: Leg, b: Leg) => Math.min(boundary, b.sent + slice) - a.sent;
        const sizes = { long: want(long, short), short: want(short, long) };
        await Promise.all(
          (['long', 'short'] as const).filter((k) => sizes[k] * st.refPrice >= 1).map((k) => sendLeg(r, st, k, sizes[k], false)),
        );
        recountPair(r.id, st);
        if (long.failures >= 3 || short.failures >= 3) startClose(st, 'leg_failed');
        else if (long.sent >= boundary * (1 - 1e-9) && short.sent >= boundary * (1 - 1e-9)) st.slicesDone++;
        if (st.slicesDone >= input.slices && (st.phase as PairState['phase']) === 'opening') st.sentAt = now;
        st.nextAt = now + Math.max(2, input.intervalSec) * 1000;
        if ((st.phase as PairState['phase']) === 'opening' && st.slicesDone >= input.slices) st.nextAt = now + 1000;
        return save(r.id, st, (st.phase as PairState['phase']) === 'closing' ? 'closing' : undefined);
      }
      // All slices sent: wait for fills (95% of what was sent, or 30 s).
      const enough = long.filled >= 0.95 * long.sent && short.filled >= 0.95 * short.sent;
      if (enough || now - (st.sentAt ?? now) >= 30_000) {
        st.phase = 'open';
        event(uid, 'pair_opened', { ...input, id: r.id });
        st.nextAt = now;
        return save(r.id, st, 'open');
      }
      st.nextAt = now + 1000;
      return save(r.id, st);
    }

    if (st.phase === 'open') {
      const { pnl: p, funding } = pnl(input, st);
      st.pnlUsd = p;
      st.fundingHourlyUsd = funding;
      // A leg the venue no longer holds (liquidated, or closed by hand) for 15 s: the other is a bare position. Close it.
      const lost = [long, short].find((l) => openUsd(l) >= 0.5 && closable(l.venue, input.sym, open(l)) === 0);
      st.lostAt = lost ? (st.lostAt ?? now) : null;
      if (lost && now - st.lostAt! >= 15_000) {
        startClose(st, 'leg_lost');
        alert(uid, 'leg_lost', `Pair ${r.id} (${input.sym}): the ${NAMES[lost.venue]} leg is gone from the venue. Closing the other leg.`, { id: r.id });
      } else if (p <= -input.stopLossUsd) startClose(st, 'stop_loss');
      else if (input.takeProfitUsd > 0 && p >= input.takeProfitUsd) startClose(st, 'take_profit');
      else if (Math.abs(open(long) + open(short)) * st.refPrice >= MIN_SLICE_USD && !inDoubt(r.id) && !s.journalDoubt(long.venue, input.sym) && !s.journalDoubt(short.venue, input.sym)) {
        // One leg filled less than the other (an order the venue took but never filled): top it up; after three
        // failures close the pair. Not while an order's outcome is in doubt: its fill may still land. Not while a venue's
        // position disagrees with the fills booked there: the session's journal check deals with that.
        const key = open(long) + open(short) > 0 ? 'short' : 'long';
        const leg = st.legs[key];
        const other = Math.abs(open(key === 'long' ? short : long));
        // The venue must show the shortfall too: a journal that books a fill short (Phoenix fills were once booked 100
        // times too small) would otherwise buy the leg a second time. Its position may hold more than the plan's own.
        const h = held(leg.venue, input.sym);
        const missing = h === null ? 0 : Math.min(Math.abs(open(long) + open(short)), other - (leg.side === 'buy' ? h : -h));
        if (missing * st.refPrice >= MIN_SLICE_USD) {
          await sendLeg(r, st, key, missing, false);
          recountPair(r.id, st);
          if (leg.failures >= 3) {
            startClose(st, 'leg_failed');
            alert(uid, 'leg_failed', `Pair ${r.id} (${input.sym}): the ${NAMES[leg.venue]} leg did not fill to match the other. Closing both legs.`, { id: r.id });
          }
        }
      }
      st.nextAt = now + 5_000;
      return save(r.id, st, (st.phase as PairState['phase']) === 'closing' ? 'closing' : undefined);
    }

    // Closing: reduce-only market orders for what each leg holds, resent until both are flat. A leg is also done
    // once the venue itself shows it gone (closed by hand, liquidated), whatever the journal still counts.
    const { pnl: p } = pnl(input, st);
    st.pnlUsd = p;
    const left = (l: Leg) => openUsd(l) >= 0.5 && !(settled(st, now) && closable(l.venue, input.sym, open(l)) === 0);
    if (!left(long) && !left(short)) return save(r.id, st, 'done', st.closeReason ?? 'closed');
    if (closeDue(st, now)) {
      if (st.closeTries === 4) stuck(r.id, `Pair ${r.id} (${input.sym})`);
      st.closeTries++;
      st.closeSentAt = now;
      await Promise.all(
        (['long', 'short'] as const).filter((k) => left(st.legs[k])).map((k) => sendLeg(r, st, k, closable(st.legs[k].venue, input.sym, open(st.legs[k])) || Math.abs(open(st.legs[k])), true, 150)),
      );
    }
    st.nextAt = now + 1000;
    return save(r.id, st);
  }

  // ── Agent ──────────────────────────────────────────────────────────────────
  // The plan's own book from the journal: net size per venue, and PnL (cash flow, fees, open size at mid).
  function agentBook(id: number, sym: string) {
    const net: Record<Venue, number> = { pacifica: 0, phoenix: 0 };
    let pnl = 0;
    const rows = all<{ venue: Venue; side: Side; size: number; cost: number; fee: number }>(
      `select f.venue, f.side, sum(f.size) size, sum(f.size * f.price) cost, sum(f.fee) fee from fills f join orders o on o.id = f.order_id
       where o.user_id = ? and o.plan_id = ? group by f.venue, f.side`,
      uid, id,
    );
    for (const x of rows) {
      const sign = x.side === 'buy' ? 1 : -1;
      net[x.venue] += sign * x.size;
      pnl -= sign * x.cost + x.fee;
    }
    for (const v of VENUES) pnl += net[v] * (mid(v, sym) ?? refMid(sym) ?? 0);
    return { net, pnl };
  }

  const reviews = new Map<number, Review | 'pending'>();
  const feeds = VENUES.map(feed);

  async function stepAgent(r: PlanRow) {
    const input: AgentInput = JSON.parse(r.input);
    const st: AgentState = JSON.parse(r.state);
    const now = Date.now();
    if (stopAsked.delete(r.id) && st.ending !== 'stopped') Object.assign(st, { ending: 'stopped', nextAt: now, log: [...st.log, { at: now, text: 'Stopped by you.' }].slice(-40) });
    if (now < st.nextAt) return;
    st.nextAt = now + 1_000;
    const status = () => (st.phase === 'holding' ? 'open' : st.phase === 'closing' ? 'closing' : 'running');
    const m = refMid(input.sym);
    if (!m) {
      st.note = "Waiting for the venues' market data…";
      return save(r.id, st);
    }
    const { net, pnl } = agentBook(r.id, input.sym);
    const flat = VENUES.every((v) => Math.abs(net[v]) * m < 0.5);
    st.pnlUsd = pnl;
    const say = (text: string) => (st.log = [...st.log, { at: now, text }].slice(-40));
    const frameMs = INTERVALS[input.frame] * 1000;
    const dir = (side: Side) => (side === 'buy' ? 'long' : 'short');

    // The governor's answer, once it is in: it sets the size of the next scalps, never an order.
    const rv = reviews.get(r.id);
    if (rv && rv !== 'pending') {
      reviews.delete(r.id);
      if (!st.governor || rv.sizeMult !== st.sizeMult || rv.source !== st.governor.source) say(`${rv.source === 'model' ? `Governor (${rv.model})` : 'Rules'}: size ${rv.sizeMult.toFixed(2)}×. ${rv.reason}`);
      st.sizeMult = rv.sizeMult;
      st.governor = rv;
    }

    // The session's own limits.
    if (!st.ending) {
      st.ending =
        pnl <= -input.lossLimitUsd ? 'stop_loss'
        : input.profitTargetUsd > 0 && pnl >= input.profitTargetUsd ? 'take_profit'
        : now >= r.created_at + input.hours * 3_600_000 ? 'expired'
        : null;
      if (st.ending) say(st.ending === 'stop_loss' ? `Session loss limit reached (${usd(pnl)}).` : st.ending === 'take_profit' ? `Session target reached (${usd(pnl)}).` : 'Session time is up.');
    }

    if (!flat) {
      // A position with no scalp on record (a late fill, a restart): adopt it with the last range seen.
      if (!st.scalp) {
        const side: Side = VENUES.reduce((n, v) => n + net[v], 0) > 0 ? 'buy' : 'sell';
        const ex = scalpExits(side === 'buy' ? 'long' : 'short', m, st.lastAtr ?? m * 0.002);
        st.scalp = { side, entry: m, ...ex, why: 'Position found', sentAt: now, filledAt: null, entryPnl: pnl, exitBy: null };
      }
      const sc = st.scalp;
      sc.filledAt ??= now;
      // Hand the stop and target to the venue, so they close the scalp even while Flume is down (Monday's way). Flume's own
      // watch below stays as the backup, and is all there is on a venue that holds no stops for Flume.
      if (!sc.stops && !st.ending && st.phase !== 'closing' && (sc.stopTries ?? 0) < 3 && now - (sc.stopTriedAt ?? 0) >= 5_000) {
        const v = VENUES.find((x) => Math.abs(net[x]) * m >= 0.5);
        const c = v && s.clients.get(v);
        if (v && c) {
          sc.stopTriedAt = now;
          if (!c.setStops) {
            sc.stopTries = 3;
            say(`${NAMES[v]} does not hold stops for Flume yet: Flume watches this scalp's stop and target itself.`);
          } else if (c.state()?.orders.some((o) => o.sym === input.sym && o.trigger !== undefined && o.external)) {
            sc.stopTries = 3; // a position's stops are one set: Flume's would replace yours
            say(`You have your own stop on ${input.sym} on ${NAMES[v]}; Flume leaves it and watches this scalp itself.`);
          } else {
            sc.stopTries = (sc.stopTries ?? 0) + 1;
            const ids = { tp: randomUUID(), sl: randomUUID() };
            try {
              await s.placeStops(r.id, v, { sym: input.sym, side: sc.side === 'buy' ? 'sell' : 'buy', size: Math.abs(net[v]), tp: sc.tp, sl: sc.sl, tpId: ids.tp, slId: ids.sl });
              sc.stops = { venue: v, ...ids };
              say(`Stop ${fmtPx(sc.sl)} and target ${fmtPx(sc.tp)} now rest on ${NAMES[v]}: they close the scalp even if Flume stops.`);
            } catch (e) {
              say(`Could not place the stop on ${NAMES[v]}: ${errText(e)}. ${sc.stopTries < 3 ? 'Trying again.' : 'Flume watches it itself.'}`);
            }
          }
        }
      }
      if (st.phase !== 'closing') {
        const long = sc.side === 'buy';
        const atStop = long ? m <= sc.sl : m >= sc.sl;
        const atTarget = long ? m >= sc.tp : m <= sc.tp;
        // With the stop and target on the venue, its order closes first; Flume steps in only if the position is still open 10 s on.
        sc.crossedAt = sc.stops && (atStop || atTarget) ? (sc.crossedAt ?? now) : null;
        const venueFirst = !st.ending && sc.crossedAt != null && now - sc.crossedAt < 10_000;
        const exit: [string, string] | null =
          st.ending ? ['session', 'Session over: closing the open scalp.']
          : venueFirst ? null
          : atStop ? ['stop', `Stop hit at ${fmtPx(m)}: closing.`]
          : atTarget ? ['target', `Target hit at ${fmtPx(m)}: closing.`]
          : now - sc.filledAt > MAX_BARS * frameMs ? ['time', `Time stop: no target after ${MAX_BARS} ${input.frame} bars. Closing.`]
          : null;
        st.phase = 'holding';
        st.note = venueFirst
          ? `At the ${atStop ? 'stop' : 'target'}: the order resting on ${NAMES[sc.stops!.venue]} is closing it.`
          : `Holding a ${dir(sc.side)} from ${fmtPx(sc.entry)}: target ${fmtPx(sc.tp)}, stop ${fmtPx(sc.sl)}. ${usd(pnl - sc.entryPnl)} on this scalp.`;
        if (!exit) return save(r.id, st, status());
        say(exit[1]);
        Object.assign(st, { phase: 'closing', closeSentAt: null, closeTries: 0 });
        sc.exitBy = exit[0];
      }
      // The venues show nothing left of it although the journal still does (closed by hand, liquidated): the plan's
      // own count is off for good, so the session ends here instead of chasing a position that is not there.
      if (settled(st, now) && VENUES.every((v) => Math.abs(net[v]) * m < 0.5 || closable(v, input.sym, net[v]) === 0)) {
        if (sc.stops) await s.cancelStops(sc.stops.venue, input.sym, [sc.stops.tp, sc.stops.sl]);
        say('The position is no longer on the venue (closed outside this session). The session ends here.');
        return save(r.id, st, 'done', st.ending ?? 'closed_elsewhere');
      }
      if (closeDue(st, now)) {
        if (st.closeTries === 4) stuck(r.id, `Agent ${r.id} (${input.sym})`);
        st.closeTries++;
        st.closeSentAt = now;
        await Promise.all(
          VENUES.filter((v) => Math.abs(net[v]) * m >= 0.5).map(async (v) => {
            try {
              const o = await s.order({ sym: input.sym, side: net[v] > 0 ? 'sell' : 'buy', size: closable(v, input.sym, net[v]) || Math.abs(net[v]), venue: v, reduceOnly: true, slippageBps: 150 }, 'agent', r.id);
              if (o.status === 'rejected') throw new Error(o.error ?? 'refused by the venue');
            } catch (e) {
              say(`Close on ${NAMES[v]} failed: ${errText(e)}`);
            }
          }),
        );
      }
      return save(r.id, st, status());
    }

    // Flat. A scalp that was open: book its result.
    if (st.scalp?.filledAt) {
      // The venue's own stop or target may have closed it; either way the other one, still resting, is taken back.
      const stops = st.scalp.stops;
      if (stops) {
        const fired = all<{ id: string }>("select id from orders where user_id = ? and status = 'filled' and id in (?, ?)", uid, stops.tp, stops.sl).map((x) => x.id);
        if (fired.includes(stops.tp)) st.scalp.exitBy = 'venue_target';
        else if (fired.includes(stops.sl)) st.scalp.exitBy = 'venue_stop';
        await s.cancelStops(stops.venue, input.sym, [stops.tp, stops.sl]);
      }
      const result = pnl - st.scalp.entryPnl;
      st.scalps++;
      if (result > 0) st.wins++;
      else st.losses++;
      const on = stops ? ` (${NAMES[stops.venue]}'s order)` : '';
      const by = { target: ' at its target', stop: ' at its stop', time: ' on its time stop', venue_target: ` at its target${on}`, venue_stop: ` at its stop${on}` }[st.scalp.exitBy ?? ''] ?? '';
      say(`Scalp ${st.scalps} ${result >= 0 ? 'made' : 'lost'} ${usd(Math.abs(result)).slice(1)}${by}. Session ${usd(pnl)}.`);
      st.scalp = null;
      st.cooldownUntil = now + frameMs;
    } else if (st.scalp) {
      if (now - st.scalp.sentAt < 15_000) {
        st.note = 'Waiting for the entry to fill…';
        return save(r.id, st, status());
      }
      say('The entry did not fill; back to watching.');
      st.scalp = null;
    }
    st.phase = 'waiting';
    if (st.ending) return save(r.id, st, 'done', st.ending);
    st.nextAt = now + 5_000;

    // The higher timeframes, read again every 15 minutes.
    if (now - st.readAt >= 15 * 60_000) {
      try {
        const [d1, h4] = await Promise.all([chart(feeds, input.sym, '1d', 15 * 60_000), chart(feeds, input.sym, '4h', 15 * 60_000)]);
        Object.assign(st, { d1: trendOf(d1!), h4: trendOf(h4!), readAt: now });
      } catch (e) {
        st.note = `Could not read the charts (${errText(e)}). Trying again.`;
        return save(r.id, st, status());
      }
    }
    // The governor, every 15 minutes: asked in the background, so the session never waits on the model.
    if (!reviews.has(r.id) && now - st.governedAt >= 15 * 60_000) {
      st.governedAt = now;
      reviews.set(r.id, 'pending');
      void governorSnapshot(input, st, m, pnl, r.created_at)
        .then((snap) => govern(snap, st.sizeMult))
        .then((d) => reviews.set(r.id, d), () => reviews.delete(r.id));
    }

    const want = input.bias === 'long' ? 'up' : 'down';
    if (!withMarket(input.bias, marketRead(st.d1, st.h4))) {
      st.note = `D1 is ${st.d1}, H4 ${st.h4}: waiting until both point ${want}, your side.`;
      return save(r.id, st, status());
    }
    if (st.sizeMult <= 0) {
      st.note = `Paused by the governor until its next review. ${st.governor?.reason ?? ''}`;
      return save(r.id, st, status());
    }
    if (now < st.cooldownUntil) {
      st.note = 'Pausing one bar after the last scalp.';
      return save(r.id, st, status());
    }
    const bars = await chart(feeds, input.sym, input.frame, 5_000).catch(() => []);
    const last = bars.at(-1);
    if (!last || last.time * 1000 <= st.lastBarT) return save(r.id, st, status());
    st.lastBarT = last.time * 1000;
    st.note = `Watching the ${input.frame} chart for ${input.bias === 'long' ? `a dip (a close ${DIP_ATR} bar ranges under the 20-bar average) to buy` : `a bounce (a close ${DIP_ATR} bar ranges over the 20-bar average) to sell`}.`;
    const sig = scalpSignal(bars, input.bias);
    if (!sig) return save(r.id, st, status());

    const ex = scalpExits(input.bias, m, sig.atr);
    const feeBps = Math.max(...VENUES.map((v) => feed(v).fees(input.sym)?.takerBps ?? 0));
    const fees = (m * 2 * feeBps) / 10_000; // per unit, taker in and out
    if (Math.abs(ex.tp - m) < MIN_TARGET_FEES * fees) {
      say(`${sig.why}, but skipped: the target is too close to clear the fees ${MIN_TARGET_FEES} times. A longer chart gives it room.`);
      return save(r.id, st, status());
    }
    // One scalp may lose at most what is left of the session's loss limit.
    const lot = Math.max(0, ...(input.venue === 'auto' ? VENUES : [input.venue]).map((v) => feed(v).lot(input.sym) ?? 0));
    const { notional, short } = scalpSize({ sizeUsd: input.sizeUsd, sizeMult: st.sizeMult, lossLeftUsd: input.lossLimitUsd + Math.min(0, pnl), riskPerUnit: Math.abs(m - ex.sl) + fees, price: m, lot });
    if (short === 'loss') {
      say('The loss limit left is too small for another scalp.');
      return save(r.id, st, 'done', 'stop_loss');
    }
    if (short === 'size') {
      say(`${sig.why}, but skipped: ${st.sizeMult.toFixed(2)}× of $${input.sizeUsd.toFixed(2)} is $${notional.toFixed(2)} on the venue's lot, under the $${MIN_SLICE_USD} minimum order. Waiting for the next signal.`);
      return save(r.id, st, status());
    }
    const side: Side = input.bias === 'long' ? 'buy' : 'sell';
    try {
      const o = await s.order({ sym: input.sym, side, notionalUsd: notional, venue: input.venue, leverage: input.leverage }, 'agent', r.id);
      if (o.status === 'rejected') throw new Error(o.error ?? 'refused by the venue');
      st.lastAtr = sig.atr;
      st.scalp = { side, entry: m, tp: ex.tp, sl: ex.sl, why: sig.why, sentAt: now, filledAt: null, entryPnl: pnl, exitBy: null };
      st.phase = 'holding';
      st.nextAt = now + 1_000;
      say(`${sig.why}: ${dir(side)} $${notional.toFixed(2)} on ${o.venue ? NAMES[o.venue] : 'the best venue'}${input.venue === 'auto' ? ' (best price)' : ''}. Target ${fmtPx(ex.tp)}, stop ${fmtPx(ex.sl)}.`);
    } catch (e) {
      st.cooldownUntil = now + frameMs;
      say(`${sig.why}, but the entry was refused: ${errText(e)}`);
    }
    return save(r.id, st, status());
  }

  /** What the governor reads: the trend, the bar range against its usual, funding on both venues and the session so far. */
  async function governorSnapshot(input: AgentInput, st: AgentState, price: number, pnl: number, createdAt: number) {
    const [bars, h1] = await Promise.all([chart(feeds, input.sym, input.frame, 5_000), chart(feeds, input.sym, '1h', 15 * 60_000)]);
    const bps = (x: number | null) => (x === null ? null : +((x / price) * 10_000).toFixed(1));
    const ranges = bars.slice(-100).map((b) => b.high - b.low).sort((a, b) => a - b);
    return {
      market: input.sym,
      bias: input.bias,
      frame: input.frame,
      price,
      trend: { d1: st.d1, h4: st.h4, h1: trendOf(h1) },
      bar_range_bps: bps(atr(bars)),
      typical_bar_range_bps: bps(ranges.length ? ranges[Math.floor(ranges.length / 2)]! : null),
      // Funding is quoted as longs pay when positive; flipped for a short so the model reads what this session pays.
      funding_your_side_pays_hourly_pct: Object.fromEntries(
        VENUES.map((v) => {
          const f = feed(v).ticker(input.sym)?.fundingHourly;
          return [v, f == null ? null : +(f * 100 * (input.bias === 'long' ? 1 : -1)).toFixed(5)];
        }),
      ),
      session: {
        pnl_usd: +pnl.toFixed(2),
        loss_limit_usd: input.lossLimitUsd,
        loss_limit_used_pct: Math.round((Math.max(0, -pnl) / input.lossLimitUsd) * 100),
        profit_target_usd: input.profitTargetUsd,
        scalps: st.scalps,
        wins: st.wins,
        losses: st.losses,
        hours_left: +Math.max(0, (createdAt + input.hours * 3_600_000 - Date.now()) / 3_600_000).toFixed(1),
      },
      size_per_scalp_usd: input.sizeUsd,
    };
  }

  // One ticker drives every running plan of this session.
  const timer = setInterval(() => {
    for (const r of running()) {
      if (busy.has(r.id)) continue;
      busy.add(r.id);
      (r.kind === 'twap' ? stepTwap(r) : r.kind === 'agent' ? stepAgent(r) : stepPair(r))
        .catch((e) => console.error(`plan ${r.id}:`, errText(e)))
        .finally(() => busy.delete(r.id));
    }
  }, 1_000);
  timer.unref();

  // The Kill stops every plan at once; its own flatten closes the positions.
  s.stopPlans = (outcome) => {
    for (const r of running()) save(r.id, JSON.parse(r.state), 'done', outcome);
  };

  const refMid = (sym: string) => {
    for (const v of ['pacifica', 'phoenix'] as Venue[]) {
      const m = mid(v, sym);
      if (m) return m;
    }
    return null;
  };

  const insert = (kind: PlanRow['kind'], sym: string, input: object, state: object) => {
    const id = Number(
      run("insert into plans (user_id, kind, sym, input, state, status, created_at) values (?, ?, ?, ?, ?, 'running', ?)", uid, kind, sym, JSON.stringify(input), JSON.stringify(state), Date.now())
        .lastInsertRowid,
    );
    const r = load(id)!;
    s.push('plan', view(r));
    return view(r);
  };

  return {
    list: () => all<PlanRow>('select * from plans where user_id = ? order by id desc limit 50', uid).map(view),

    startTwap(input: TwapInput) {
      if (s.settings().killed) throw new RiskError('Trading is stopped (Kill). Resume it on the Risk page first.');
      // The venues floor each slice to their lot: the minimum counts after that (the coarser lot when routed).
      const lot = Math.max(0, ...(input.venue === 'auto' ? VENUES : [input.venue]).map((v) => feed(v).lot(input.sym) ?? 0));
      const slice = onLot(input.notionalUsd / input.slices, refMid(input.sym) ?? 0, lot);
      if (slice < MIN_SLICE_USD) throw sliceTooSmall(slice);
      const everyMs = input.slices > 1 ? (input.durationMin * 60_000) / (input.slices - 1) : 0;
      const state: TwapState = { slicesDone: 0, sentUsd: 0, filled: 0, cost: 0, errors: [], everyMs, nextAt: Date.now(), failures: 0 };
      return insert('twap', input.sym, input, state);
    },

    startPair(input: PairInput) {
      if (s.settings().killed) throw new RiskError('Trading is stopped (Kill). Resume it on the Risk page first.');
      for (const v of [input.longVenue, input.shortVenue]) {
        if (!s.clients.has(v)) throw new RiskError(`${NAMES[v]} is not connected. A pair needs both venues.`, 'venue');
      }
      const ref = refMid(input.sym);
      if (!ref) throw new RiskError("Waiting for the venues' market data…");
      // Both legs trade the same size, so every slice is a whole number of the coarser venue's lots.
      const lot = Math.max(feed(input.longVenue).lot(input.sym) ?? NaN, feed(input.shortVenue).lot(input.sym) ?? NaN);
      if (!(lot > 0)) throw new RiskError("Waiting for the venues' market data…");
      const slice = Math.floor(input.notionalUsd / ref / input.slices / lot + 1e-9) * lot;
      if (slice * ref < MIN_SLICE_USD) throw sliceTooSmall(slice * ref);
      const leg = (venue: Venue, side: Side): Leg => ({ venue, side, sent: 0, filled: 0, closed: 0, cost: 0, closedCost: 0, fees: 0, failures: 0 });
      const state: PairState = {
        phase: 'opening',
        slicesDone: 0,
        targetSize: slice * input.slices,
        refPrice: ref,
        legs: { long: leg(input.longVenue, 'buy'), short: leg(input.shortVenue, 'sell') },
        pnlUsd: 0,
        fundingHourlyUsd: 0,
        errors: [],
        nextAt: Date.now(),
        sentAt: null,
        closeReason: null,
        closeSentAt: null,
        closeTries: 0,
      };
      return insert('pair', input.sym, input, state);
    },

    startAgent(input: AgentInput, read: Insight | null) {
      if (s.settings().killed) throw new RiskError('Trading is stopped (Kill). Resume it on the Risk page first.');
      if (!refMid(input.sym)) throw new RiskError("Waiting for the venues' market data…");
      const now = Date.now();
      const log = [
        {
          at: now,
          text: `Started: ${input.bias} bias on ${input.sym}, ${input.frame} chart, $${input.sizeUsd.toFixed(2)} a scalp, for ${input.hours} h or until ${usd(-input.lossLimitUsd)}${input.profitTargetUsd > 0 ? ` or ${usd(input.profitTargetUsd)}` : ''}.`,
        },
      ];
      if (read) log.push({ at: now, text: `Market read (${read.source === 'model' ? read.model : 'rules'}): ${read.summary}` });
      const state: AgentState = {
        phase: 'waiting',
        d1: read?.d1 ?? 'neutral',
        h4: read?.h4 ?? 'neutral',
        readAt: read ? now : 0,
        lastBarT: 0,
        lastAtr: null,
        scalp: null,
        scalps: 0,
        wins: 0,
        losses: 0,
        pnlUsd: 0,
        sizeMult: 1,
        governedAt: 0,
        governor: null,
        note: 'Starting…',
        log,
        nextAt: now,
        cooldownUntil: 0,
        ending: null,
        closeSentAt: null,
        closeTries: 0,
      };
      return insert('agent', input.sym, input, state);
    },

    /** TWAP: no more slices (cancelled). Pair: close both legs (closed). Agent: close its position, then stop. */
    cancel(id: number) {
      const r = load(id);
      if (!r) return null;
      if (r.status === 'done') return view(r);
      const st = JSON.parse(r.state);
      if (busy.has(id) && r.kind !== 'twap') stopAsked.add(id);
      if (r.kind === 'twap') save(id, st, 'done', 'cancelled');
      else if (r.kind === 'agent') {
        // Stop: no new scalp, and the open one is closed now.
        if (st.ending !== 'stopped') st.log = [...st.log, { at: Date.now(), text: 'Stopped by you.' }].slice(-40);
        Object.assign(st, { ending: 'stopped', nextAt: Date.now() });
        save(id, st, st.phase === 'waiting' ? 'running' : st.phase === 'holding' ? 'open' : 'closing');
      } else if (st.phase !== 'closing') {
        startClose(st, 'closed');
        st.nextAt = Date.now();
        save(id, st, 'closing');
      }
      return view(load(id)!);
    },

    hasRunning: () => running().length > 0,
    stop: () => clearInterval(timer),
  };
}

export type Plans = ReturnType<typeof plansFor>;

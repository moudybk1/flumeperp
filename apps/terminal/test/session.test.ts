// The session's safety paths on paper accounts, with a made-up book: the daily loss, the Kill, pair sizing and closes.
// Its own database in a temp folder, set before the server modules load. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MarketFeed } from '../server/venues/feed.ts';
import type { Venue } from '../server/engine/router.ts';

process.env.FLUME_MODE = 'paper';
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'flume-test-'));
const { createSessions } = await import('../server/engine/session.ts');
const { plansFor } = await import('../server/engine/plans.ts');
const { all, run, userByWallet } = await import('../server/db.ts');
const { VenueError } = await import('../server/venues/types.ts');

const market = { bid: 99.9, ask: 100.1, live: true, at: () => Date.now(), noBook: false };
const feedOf = (venue: Venue, lot: number): MarketFeed => ({
  venue,
  start() {},
  live: () => market.live,
  book: () => (market.noBook ? undefined : { bids: [{ price: market.bid, size: 1000 }], asks: [{ price: market.ask, size: 1000 }], at: market.at() }),
  ticker: () => undefined,
  fees: () => ({ takerBps: 4, makerBps: 1 }),
  lot: () => lot,
  candles: async () => [],
  trades: async () => [],
});
const feeds = [feedOf('pacifica', 0.01), feedOf('phoenix', 0.1)];
const feed = (v: Venue) => feeds.find((f) => f.venue === v)!;
const sessions = createSessions(feeds);
let n = 0;
const open = async () => {
  const u = userByWallet(`guest:test${++n}`);
  const s = await sessions.open({ id: u.id, wallet: u.wallet });
  return { s, tick: () => (s as unknown as { tick(): Promise<void> }).tick() };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(200);
  assert.ok(ok(), `not reached within ${ms} ms`);
};

test('daily loss: a venue that drops out or connects late moves nothing; a real loss counts and stays', async () => {
  const { s, tick } = await open();
  await tick();
  assert.equal(s.day().lossUsd, 0);
  const phoenix = s.clients.get('phoenix')!;
  s.clients.delete('phoenix'); // its key was removed, or it failed to reconnect
  await tick();
  assert.equal(s.day().lossUsd, 0, 'a missing venue is not a loss');
  s.clients.set('phoenix', phoenix);
  await tick();
  assert.equal(s.day().startEquity, 2000);

  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  Object.assign(market, { bid: 89.9, ask: 90.1 }); // mid 100 → 90: about 10 USD down on one unit bought at 100.1
  await tick();
  const loss = s.day().lossUsd;
  assert.ok(loss > 10 && loss < 10.5, `loss ${loss}`);
  s.clients.delete('pacifica');
  await tick();
  assert.equal(s.day().lossUsd, loss, 'the loss stays when its venue drops out');
  Object.assign(market, { bid: 99.9, ask: 100.1 });
});

test('daily loss: no day row while a position has no book to price it (a restart before the books arrive)', async () => {
  const { s, tick } = await open();
  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  const { run, all } = await import('../server/db.ts');
  run('delete from venue_days where user_id = ?', s.user.id); // a new UTC day, the books not in yet
  market.noBook = true;
  await tick();
  market.noBook = false;
  const rows = () => all<{ venue: string }>('select venue from venue_days where user_id = ?', s.user.id).map((r) => r.venue).sort();
  assert.deepEqual(rows(), ['phoenix'], 'Pacifica, valued at the entry price, writes nothing');
  await tick();
  assert.deepEqual(rows(), ['pacifica', 'phoenix']);
  assert.equal(s.day().lossUsd, 0);
});

test('Kill: closes on a stale book, and a cancel that fails does not keep a position open', async () => {
  const { s } = await open();
  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  await s.order({ sym: 'SOL', side: 'sell', size: 1, venue: 'phoenix' });
  s.clients.get('phoenix')!.cancelAll = async () => {
    throw new Error('boom');
  };
  Object.assign(market, { live: false, at: () => Date.now() - 60_000 }); // both feeds silent, books a minute old
  await assert.rejects(s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' }), /stale/, 'nothing opens on a stale book');
  const { results } = await s.kill('manual');
  Object.assign(market, { live: true, at: () => Date.now() });
  for (const c of s.clients.values()) assert.deepEqual(c.state()!.positions, []);
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  assert.match(results[1]!.error!, /orders not cancelled \(boom\)/);
  assert.equal(s.settings().killed?.pending, false, 'nothing is left to retry');
});

test('pairs: slices under 10 USD are refused; both legs use the coarser lot; a leg closed by hand does not block the close', async () => {
  const { s } = await open();
  const p = plansFor(s, feed);
  const pair = { sym: 'SOL', longVenue: 'pacifica' as const, shortVenue: 'phoenix' as const, intervalSec: 2, stopLossUsd: 50, takeProfitUsd: 0 };
  assert.throws(() => p.startPair({ ...pair, notionalUsd: 30, slices: 4 }), /under the venues' \$10 minimum/);
  assert.throws(() => p.startTwap({ sym: 'SOL', side: 'buy', notionalUsd: 30, slices: 4, durationMin: 1, venue: 'auto' }), /under the venues' \$10 minimum/);

  // 125 USD at mid 100 is 1.25 SOL: 1.2 on Phoenix's 0.1 lot, so 1.2 on both legs.
  const v = p.startPair({ ...pair, notionalUsd: 125, slices: 1 });
  assert.ok(Math.abs(v.state.targetSize - 1.2) < 1e-9, `target ${v.state.targetSize}`);
  const plan = () => p.list().find((x) => x.id === v.id)!;
  await until(() => plan().status === 'open', 10_000);
  const sizes = () => [...s.clients.values()].map((c) => c.state()!.positions[0]?.size ?? 0);
  assert.deepEqual(sizes().map((x) => +x.toFixed(9)), [1.2, -1.2]);

  await s.close('SOL', 'phoenix'); // by hand, outside the plan: its journal still counts this leg as open
  p.cancel(v.id);
  await until(() => plan().status === 'done', 20_000); // the other leg closes, and 8 s later the venue's word settles it
  assert.equal(plan().outcome, 'closed');
  assert.deepEqual(sizes(), [0, 0]);
  p.stop();
});

test('an order that times out after it left is unknown, not refused, and a fill that landed stays filled (QA #7)', async () => {
  const { s } = await open();
  const c = s.clients.get('pacifica')!;
  const place = c.place;
  const buy = () => s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  c.place = async (r) => {
    r.onRef?.(r.clientId);
    await place(r); // it fills, then the answer is lost
    throw new VenueError('unavailable', 'Pacifica unreachable: The operation was aborted due to timeout');
  };
  assert.equal((await buy()).status, 'filled');
  c.place = async (r) => {
    r.onRef?.(r.clientId);
    throw new VenueError('unavailable', 'Pacifica unreachable: The operation was aborted due to timeout');
  };
  assert.equal((await buy()).status, 'unknown');
  c.place = async () => {
    throw new VenueError('unavailable', 'Pacifica unreachable: connect ECONNREFUSED'); // before it left
  };
  assert.equal((await buy()).status, 'rejected');
  c.place = place;
  const rows = s.history('orders', 10) as { status: string }[];
  assert.deepEqual(rows.map((r) => r.status).sort(), ['filled', 'rejected', 'unknown']);
});

test('the position limit counts resting orders and orders the account state cannot show yet (QA #3)', async () => {
  // Resting post-only buys: 4 × 2.5 SOL rest; the fifth would take the position to 12.5 SOL, 1,250 USD at mid.
  const { s } = await open();
  const limit = () => s.order({ sym: 'SOL', side: 'buy', size: 2.5, type: 'limit', price: 97, venue: 'pacifica' });
  for (let i = 0; i < 4; i++) assert.equal((await limit()).status, 'resting');
  await assert.rejects(limit(), /position to 1,250 USD; your limit is 1,000 USD/);
  await assert.rejects(s.order({ sym: 'SOL', side: 'buy', size: 2, venue: 'phoenix' }), /position to 1,200 USD/, 'a market buy on the other venue too');
  assert.equal((await s.order({ sym: 'SOL', side: 'sell', size: 2, venue: 'phoenix' })).status, 'filled', 'the other side is not blocked');
  await s.kill('manual');
  s.resume();

  // A live account is a REST snapshot a few seconds old: fills after it still count.
  const { s: s2 } = await open();
  const c = s2.clients.get('pacifica')!;
  const snap = { ...c.state()!, at: Date.now() - 2_000 };
  c.state = () => snap;
  const buy = () => s2.order({ sym: 'SOL', side: 'buy', size: 2, venue: 'pacifica' });
  for (let i = 0; i < 5; i++) assert.equal((await buy()).status, 'filled');
  await assert.rejects(buy(), /position to 1,200 USD/);
});

test('daily loss: a zero equity read is no reading; Resume over the limit is refused, not Killed again (QA #5)', async () => {
  const { s, tick } = await open();
  await tick();
  const c = s.clients.get('phoenix')!;
  const state = c.state;
  c.state = () => ({ ...state()!, equityUsd: 0 }); // an answer without the equity field
  await tick();
  assert.equal(s.day().lossUsd, 0);
  assert.equal(s.settings().killed, null);
  c.state = state;

  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  Object.assign(market, { bid: 89.9, ask: 90.1 }); // about 10 USD down
  s.saveSettings({ dailyLossUsd: 5 });
  await tick();
  await until(() => s.settings().killed?.reason === 'daily_loss' && !(s as unknown as { killing: boolean }).killing, 5_000);
  Object.assign(market, { bid: 99.9, ask: 100.1 });
  assert.throws(() => s.resume(), /Raise the limit to resume/);
  assert.ok(s.settings().killed);
  s.saveSettings({ dailyLossUsd: 50 });
  s.resume();
  await tick();
  assert.equal(s.settings().killed, null);
});

test('Kill: a venue that did not connect is reported not closed, and the Kill retries once it is back (QA #6)', async () => {
  const { s, tick } = await open();
  await s.order({ sym: 'SOL', side: 'sell', size: 1, venue: 'phoenix' });
  const phoenix = s.clients.get('phoenix')!;
  s.clients.delete('phoenix'); // its key is active, but it failed to reconnect
  s.venueState.set('phoenix', { state: 'error', message: 'Phoenix unreachable' });
  const { results } = await s.kill('manual');
  assert.deepEqual(results.map((r) => [r.venue, r.ok]), [['pacifica', true], ['phoenix', false]]);
  assert.match(results[1]!.error!, /not connected/);
  assert.equal(s.settings().killed?.pending, true);
  await tick();
  assert.equal(s.settings().killed?.pending, true, 'still pending while the venue is down');
  s.clients.set('phoenix', phoenix);
  s.venueState.set('phoenix', { state: 'connected', message: null });
  (s as unknown as { killTriedAt: number }).killTriedAt = 0;
  await tick();
  await until(() => s.settings().killed?.pending === false, 5_000);
  assert.deepEqual(phoenix.state()!.positions, []);
});

test('Kill and a paper reset mark resting orders cancelled in the journal (QA #10)', async () => {
  const { s } = await open();
  const rest = () => s.order({ sym: 'SOL', side: 'buy', size: 1, type: 'limit', price: 98, venue: 'pacifica' });
  const status = (id: string) => (s.history('orders', 50) as { id: string; status: string }[]).find((r) => r.id === id)!.status;
  const a = await rest();
  await s.kill('manual');
  assert.equal(status(a.id), 'cancelled');
  s.resume();
  const b = await rest();
  await s.resetPaper();
  assert.equal(status(b.id), 'cancelled');
});

test('pairs: a leg the venue took but never filled is topped up once the pair opens (QA #4)', async () => {
  const { s } = await open();
  const p = plansFor(s, feed);
  const c = s.clients.get('phoenix')!;
  const place = c.place;
  c.place = async (r) => ({ ref: r.clientId, status: 'sent' }); // accepted, never filled
  const v = p.startPair({ sym: 'SOL', longVenue: 'pacifica', shortVenue: 'phoenix', notionalUsd: 120, slices: 1, intervalSec: 2, stopLossUsd: 50, takeProfitUsd: 0 });
  const plan = () => p.list().find((x) => x.id === v.id)!;
  await until(() => plan().state.slicesDone === 1, 5_000);
  c.place = place;
  // Two minutes on: the short order is no longer in doubt, and the pair opened (after 30 s) with that leg empty.
  run('update orders set created_at = created_at - 120000 where plan_id = ?', v.id);
  run("update plans set state = json_set(state, '$.sentAt', ?) where id = ?", Date.now() - 31_000, v.id);
  const sizes = () => [...s.clients.values()].map((x) => +(x.state()!.positions[0]?.size ?? 0).toFixed(9));
  await until(() => sizes()[1] === -1.2, 10_000);
  assert.deepEqual(sizes(), [1.2, -1.2]);
  assert.equal(plan().status, 'open');
  p.stop();
});

test('daily loss: a withdrawal the venue reports is not a loss, and does not Kill (QA #5)', async () => {
  const { s, tick } = await open();
  await tick();
  const c = s.clients.get('pacifica')!;
  const state = c.state;
  let out = 0;
  c.transfers = async () => -out;
  c.state = () => ({ ...state()!, equityUsd: state()!.equityUsd - out });
  out = 300; // the user withdrew 300 USD from Pacifica
  await tick();
  assert.equal(s.day().lossUsd, 0);
  assert.equal(s.settings().killed, null);

  c.transfers = async () => {
    throw new Error('Pacifica unreachable');
  };
  out = 400; // another 100 USD gone, and the venue cannot say why: that counts
  (s as unknown as { transfersAt: Map<string, number> }).transfersAt.clear();
  await tick();
  assert.equal(s.day().lossUsd, 100);
  await until(() => s.settings().killed?.reason === 'daily_loss', 5_000);
});

// ── QA group B ───────────────────────────────────────────────────────────────

test('Kill: a second one while the first runs is told so', async () => {
  const { s } = await open();
  assert.equal(s.killRunning, false);
  const k = s.kill('manual');
  assert.equal(s.killRunning, true);
  await k;
  assert.equal(s.killRunning, false);
  s.resume();
});

test('route preview and orders price this account: venues it cannot trade are not chosen; its builder fee is added', async () => {
  const { s } = await open();
  assert.deepEqual(s.books('SOL').map((b) => [b.venue, b.tradable, b.takerFeeBps]), [['pacifica', true, 4], ['phoenix', true, 4]]);
  const phoenix = s.clients.get('phoenix')!;
  s.clients.delete('phoenix');
  (s.clients.get('pacifica') as { feeBps?: number }).feeBps = 2; // an approved builder code
  assert.deepEqual(s.books('SOL').map((b) => [b.venue, b.tradable, b.takerFeeBps]), [['pacifica', true, 6], ['phoenix', false, 4]]);
  s.clients.set('phoenix', phoenix);
  (s.clients.get('pacifica') as { feeBps?: number }).feeBps = 0;
});

test('TWAP: the $10 minimum counts after the slice is floored to the lot', async () => {
  const { s } = await open();
  const p = plansFor(s, feed);
  Object.assign(market, { bid: 129.9, ask: 130.1 }); // Phoenix's 0.1 SOL lot is $13, Pacifica's 0.01 is $1.30
  try {
    const twap = { sym: 'SOL', side: 'buy' as const, notionalUsd: 24, slices: 2, durationMin: 60 };
    assert.throws(() => p.startTwap({ ...twap, venue: 'auto' }), /\$0\.00, under the venues' \$10 minimum/); // $12 is under one 0.1 lot
    const v = p.startTwap({ ...twap, venue: 'pacifica' }); // $12 → 0.09 SOL = $11.70
    p.cancel(v.id);
  } finally {
    Object.assign(market, { bid: 99.9, ask: 100.1 });
    p.stop();
  }
});

const { scalpSize } = await import('../server/engine/plans.ts');

test('agent size: a governor cut under the minimum only skips the entry; a loss limit too small for one ends the session', () => {
  const base = { sizeUsd: 15, sizeMult: 1, lossLeftUsd: 100, riskPerUnit: 1, price: 100, lot: 0 };
  assert.deepEqual(scalpSize(base), { notional: 15, short: null });
  assert.equal(scalpSize({ ...base, sizeMult: 0.5 }).short, 'size', '$15 at 0.5× is $7.50: wait, do not stop');
  assert.equal(scalpSize({ ...base, lossLeftUsd: 0.05 }).short, 'loss', 'a stop 1 away with $0.05 left allows $5');
  assert.deepEqual(scalpSize({ ...base, lot: 0.13 }), { notional: 13, short: null }, '$15 on a $13 lot is one lot');
  assert.equal(scalpSize({ ...base, lot: 0.2 }).short, 'size', '$15 on a $20 lot is nothing: wait');
});

test('close: a size the visible book cannot take whole goes out in parts until the position is flat', async () => {
  const { s } = await open();
  await s.order({ sym: 'SOL', side: 'buy', size: 2.25, venue: 'pacifica' });
  const pac = feeds[0]!;
  const full = pac.book;
  pac.book = () => ({ bids: [{ price: market.bid, size: 1 }], asks: [{ price: market.ask, size: 1 }], at: Date.now() }); // 1 SOL visible
  try {
    const out = await s.close('SOL', 'pacifica');
    assert.deepEqual(out.map((o) => [o.size, o.status]), [[1, 'filled'], [1, 'filled'], [0.25, 'filled']]);
    assert.deepEqual(s.clients.get('pacifica')!.state()!.positions, []);
  } finally {
    pac.book = full;
  }
});

test('pair PnL counts what was closed: after the close it equals what the paper accounts made', async () => {
  const { s } = await open();
  const p = plansFor(s, feed);
  const before = s.equity();
  const v = p.startPair({ sym: 'SOL', longVenue: 'pacifica', shortVenue: 'phoenix', notionalUsd: 120, slices: 1, intervalSec: 2, stopLossUsd: 50, takeProfitUsd: 0 });
  const plan = () => p.list().find((x) => x.id === v.id)!;
  await until(() => plan().status === 'open', 10_000);
  Object.assign(market, { bid: 109.9, ask: 110.1 });
  try {
    p.cancel(v.id);
    await until(() => plan().status === 'done', 20_000);
    const made = s.equity() - before;
    assert.ok(made < -0.4, `the pair lost on the spread: ${made}`);
    assert.ok(Math.abs(plan().state.pnlUsd - made) < 1e-6, `plan ${plan().state.pnlUsd} vs accounts ${made}`);
  } finally {
    Object.assign(market, { bid: 99.9, ask: 100.1 });
    p.stop();
  }
});

test('guest sessions: one idle with nothing open is dropped and comes back from the database; a position keeps it', async () => {
  const { s } = await open();
  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  assert.ok(!sessions.evict(0, () => false).includes(s.user.id), 'a position keeps the session');
  await s.close('SOL');
  const equity = s.equity();
  assert.ok(!sessions.evict(0, (x) => x === s).includes(s.user.id), 'a running plan keeps it');
  assert.ok(sessions.evict(0, () => false).includes(s.user.id));
  assert.equal(sessions.get(s.user.id), undefined);
  const back = await sessions.open(s.user);
  assert.notEqual(back, s);
  assert.ok(Math.abs(back.equity() - equity) < 1e-9, 'the paper balances come back');
});

test('route history carries the order status: a route the venue refused is marked rejected', async () => {
  const { s } = await open();
  const o = await s.order({ sym: 'SOL', side: 'sell', size: 1, reduceOnly: true, venue: 'pacifica' }); // nothing to reduce
  assert.equal(o.status, 'rejected');
  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
  assert.deepEqual((s.history('routes', 10) as { status: string }[]).map((r) => r.status), ['filled', 'rejected']);
});

test("agent stops: journaled as the plan's orders, so the one the venue fires reaches the plan; the other is taken back", async () => {
  const { s } = await open();
  const planId = Number(run("insert into plans (user_id, kind, sym, input, state, status, created_at) values (?, 'agent', 'SOL', '{}', '{}', 'running', ?)", s.user.id, Date.now()).lastInsertRowid);
  await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' }, 'agent', planId);
  const tpId = crypto.randomUUID(), slId = crypto.randomUUID();
  await s.placeStops(planId, 'pacifica', { sym: 'SOL', side: 'sell', size: 1, tp: 110, sl: 95, tpId, slId });
  const row = (id: string) => all<{ status: string; plan_id: number; kind: string }>('select status, plan_id, kind from orders where id = ?', id)[0]!;
  assert.deepEqual([row(tpId).status, row(slId).status, row(slId).kind, row(slId).plan_id], ['resting', 'resting', 'stop', planId]);
  try {
    Object.assign(market, { bid: 94, ask: 94.2 }); // mid 94.1, under the stop
    await until(() => row(slId).status === 'filled', 3_000);
    const fill = all<{ plan_id: number; side: string }>('select o.plan_id, f.side from fills f join orders o on o.id = f.order_id where o.id = ?', slId).map((x) => ({ ...x }));
    assert.deepEqual(fill, [{ plan_id: planId, side: 'sell' }], "the stop's fill is the plan's");
    await s.cancelStops('pacifica', 'SOL', [tpId, slId]);
    assert.deepEqual([row(tpId).status, row(slId).status], ['cancelled', 'filled']);
    assert.equal(s.clients.get('pacifica')!.state()!.orders.length, 0);
  } finally {
    Object.assign(market, { bid: 99.9, ask: 100.1 });
  }
});

test("agent: a scalp's stop and target rest on the venue; the stop it fires closes the scalp, books it, and takes the target back", async () => {
  const { s } = await open();
  const p = plansFor(s, feed);
  try {
    const v = p.startAgent({ sym: 'SOL', bias: 'long', frame: '15m', sizeUsd: 100, lossLimitUsd: 50, profitTargetUsd: 0, hours: 1, venue: 'pacifica' }, null);
    await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' }, 'agent', v.id); // a fill the plan owns, as after a restart
    const plan = () => p.list().find((x) => x.id === v.id)!;
    await until(() => !!plan().state.scalp?.stops, 8_000);
    const { tp, sl } = plan().state.scalp.stops;
    // Adopted at mid 100 with 0.2% as its range: target 100.6, stop 99.4, both resting on paper Pacifica.
    assert.deepEqual(s.clients.get('pacifica')!.state()!.orders.map((o) => [o.ref, o.trigger]), [[tp, 100.6], [sl, 99.4]]);
    Object.assign(market, { bid: 99.2, ask: 99.4 }); // mid 99.3: the venue's stop fires, Flume waits on it
    await until(() => plan().state.scalps === 1, 10_000);
    assert.match(plan().state.log.map((l: { text: string }) => l.text).join('\n'), /Scalp 1 lost \$[\d.]+ at its stop \(Pacifica's order\)/);
    const status = (id: string) => all<{ status: string }>('select status from orders where id = ?', id)[0]!.status;
    assert.deepEqual([status(sl), status(tp)], ['filled', 'cancelled']);
    assert.equal(s.clients.get('pacifica')!.state()!.orders.length, 0, 'no stop left to fire on the next position');
    assert.equal(all('select 1 from orders where plan_id = ? and source = ? and reduce_only = 1 and kind = ?', v.id, 'agent', 'market').length, 0, 'Flume sent no close of its own');
  } finally {
    Object.assign(market, { bid: 99.9, ask: 100.1 });
    p.stop();
  }
});

test('journal check: fills booked wrong stop new orders after 20 s and Kill after 90 s, closing on the venue positions', async () => {
  const { mock } = await import('node:test');
  const { s, tick } = await open();
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 3_600_000 }); // past the 30 s quiet window of earlier tests' orders
  try {
    await tick();
    mock.timers.tick(31_000);
    await tick(); // quiet, and the same for 30 s: SOL's offset is taken at 0
    await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
    run('update fills set size = size / 100 where user_id = ?', s.user.id); // a fill booked 100 times too small
    await tick();
    assert.equal(s.journalDoubt('pacifica', 'SOL'), false, 'a fill may still be on its way');
    mock.timers.tick(15_000);
    await tick();
    assert.equal(s.journalDoubt('pacifica', 'SOL'), false, 'a fill can trail its position by seconds');
    mock.timers.tick(6_000);
    await tick();
    assert.equal(s.journalDoubt('pacifica', 'SOL'), true);
    await assert.rejects(s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' }), /disagree/);
    assert.equal(s.journalDoubt('phoenix', 'SOL'), false, 'the other venue trades on');
    assert.equal((await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'auto' })).venue, 'phoenix', 'an automatic route goes to the other venue');
    mock.timers.tick(70_000);
    await tick();
    await until(() => !s.killRunning, 5_000);
    assert.equal(s.settings().killed?.reason, 'journal_mismatch:pacifica');
    assert.deepEqual(s.clients.get('pacifica')!.state()!.positions, [], "closed on Pacifica's own 1 SOL, not the 0.01 booked");
    assert.deepEqual(s.clients.get('phoenix')!.state()!.positions, [], 'and the other venue too');
  } finally {
    mock.timers.reset();
  }
});

test('daily loss: SOL on deposit moving in price is no loss; a row from before the collateral columns keeps what it had', async () => {
  const { s, tick } = await open();
  const real = s.clients.get('pacifica')!;
  let collateral = 30; // SOL on deposit, at market value, inside the venue's equity
  let traded = 0; // a trading result on top
  s.clients.set('pacifica', Object.assign(Object.create(real), {
    state: () => {
      const st = real.state();
      return st && { ...st, equityUsd: st.equityUsd + collateral + traded, collateralUsd: collateral };
    },
  }));
  run('delete from venue_days where user_id = ?', s.user.id); // the session's first tick read the account without the SOL
  await tick();
  collateral = 20; // SOL down a third
  await tick();
  assert.equal(s.day().lossUsd, 0, 'a SOL price move is no trading loss');
  traded = -5;
  await tick();
  assert.equal(s.day().lossUsd, 5);
  run('update venue_days set start_collateral = null where user_id = ?', s.user.id); // as rows written before this
  collateral = 10;
  await tick(); // takes its start_collateral now: what the row had stays, frozen
  const frozen = s.day().lossUsd;
  assert.equal(frozen, 5 + 10 + 10, 'the old row counted SOL moves until now');
  collateral = 5;
  await tick();
  assert.equal(s.day().lossUsd, frozen, 'and none from here on');
  s.clients.set('pacifica', real);
});

test('isolated positions: Flume says it cannot close them, once, and the Kill names them as left open', async () => {
  const { s, tick } = await open();
  const real = s.clients.get('phoenix')!;
  s.clients.set('phoenix', Object.assign(Object.create(real), {
    state: () => {
      const st = real.state();
      return st && { ...st, unmanaged: [{ sym: 'SOL', size: 8.85, entryPrice: 59 }] };
    },
  }));
  await tick();
  await tick();
  const said = () => all<{ detail: string }>("select detail from events where user_id = ? and kind = 'unmanaged'", s.user.id);
  assert.equal(said().length, 1);
  assert.match(JSON.parse(said()[0]!.detail).text, /SOL 8\.85 on an isolated subaccount/);
  await s.kill('manual');
  const killed = all<{ detail: string }>("select detail from events where user_id = ? and kind = 'killed'", s.user.id);
  assert.match(JSON.parse(killed[0]!.detail).text, /Left open on isolated subaccounts Flume cannot close: Phoenix SOL 8\.85/);
  s.clients.set('phoenix', real);
});

test('pairs: a leg the journal books short but the venue holds whole is not bought again (the Phoenix 100× fill bug)', async () => {
  const { s } = await open();
  const p = plansFor(s, feed);
  const v = p.startPair({ sym: 'SOL', longVenue: 'pacifica', shortVenue: 'phoenix', notionalUsd: 120, slices: 1, intervalSec: 2, stopLossUsd: 50, takeProfitUsd: 0 });
  const plan = () => p.list().find((x) => x.id === v.id)!;
  await until(() => plan().status === 'open', 40_000);
  const sizes = () => [...s.clients.values()].map((x) => +(x.state()!.positions[0]?.size ?? 0).toFixed(9));
  assert.deepEqual(sizes(), [1.2, -1.2]);
  // As 2026-12-08: the short leg's fill booked 100 times too small, its order long past any doubt.
  run("update fills set size = size / 100 where user_id = ? and venue = 'phoenix'", s.user.id);
  run('update orders set created_at = created_at - 120000 where plan_id = ?', v.id);
  const orders = () => all('select id from orders where plan_id = ?', v.id).length;
  const before = orders();
  await wait(7_000); // past the open phase's 5 s step
  assert.equal(orders(), before, 'no top-up: Phoenix already holds the whole leg');
  assert.deepEqual(sizes(), [1.2, -1.2]);
  p.stop();
});

test('journal check: a position seen before its fill is booked is not taken as the offset; a reconnect starts afresh', async () => {
  const { mock } = await import('node:test');
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 7_200_000 }); // before the session's own first tick
  const { s, tick } = await open();
  try {
    const real = s.clients.get('pacifica')!;
    let early = true; // the venue shows a hand-bought 1 SOL whose fill is not booked for 15 s
    s.clients.set('pacifica', Object.assign(Object.create(real), {
      state: () => {
        const st = real.state();
        return st && (early ? { ...st, positions: [{ sym: 'SOL', size: 1, entryPrice: 100 }] } : st);
      },
    }));
    for (let i = 0; i < 3; i++) {
      await tick();
      mock.timers.tick(5_000);
    }
    early = false; // booked: the offset is 0 from here on
    for (let i = 0; i < 25; i++) {
      await tick();
      mock.timers.tick(5_000);
    }
    assert.equal(s.settings().killed, null, 'no Kill from the offset seen before the fill was booked');
    assert.equal(s.journalDoubt('pacifica', 'SOL'), false);

    // A position, its offset taken; then Reset Paper empties the account while the fills stay: a new client, a new offset.
    s.clients.set('pacifica', real);
    await s.order({ sym: 'SOL', side: 'buy', size: 1, venue: 'pacifica' });
    for (let i = 0; i < 14; i++) {
      await tick();
      mock.timers.tick(5_000);
    }
    await s.resetPaper();
    for (let i = 0; i < 25; i++) {
      await tick();
      mock.timers.tick(5_000);
    }
    assert.equal(s.settings().killed, null, 'no Kill after a reset');
  } finally {
    mock.timers.reset();
  }
});

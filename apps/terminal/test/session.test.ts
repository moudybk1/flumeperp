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
const { userByWallet } = await import('../server/db.ts');

const market = { bid: 99.9, ask: 100.1, live: true, at: () => Date.now() };
const feedOf = (venue: Venue, lot: number): MarketFeed => ({
  venue,
  start() {},
  live: () => market.live,
  book: () => ({ bids: [{ price: market.bid, size: 1000 }], asks: [{ price: market.ask, size: 1000 }], at: market.at() }),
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

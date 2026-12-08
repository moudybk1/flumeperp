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
const { run, userByWallet } = await import('../server/db.ts');
const { VenueError } = await import('../server/venues/types.ts');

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

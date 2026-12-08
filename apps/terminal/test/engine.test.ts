// Routing math (Blueprint §11.1) and paper fills (§11.7). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route, sweep, type VenueBook } from '../server/engine/router.ts';
import { applyFill, newPaperVenue } from '../server/venues/paper.ts';
import { spawnSync } from 'node:child_process';

const book = (venue: VenueBook['venue'], bid: number, asks: [number, number][], takerFeeBps: number, tradable = true): VenueBook => ({
  venue,
  bids: [{ price: bid, size: 100 }],
  asks: asks.map(([price, size]) => ({ price, size })),
  takerFeeBps,
  tradable,
});
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('sweep walks levels best first and stops at the limit', () => {
  const levels = [{ price: 100, size: 1 }, { price: 101, size: 1 }, { price: 103, size: 5 }];
  assert.deepEqual(sweep(levels, 2, 102, 'buy'), { filled: 2, avg: 100.5 });
  assert.deepEqual(sweep(levels, 5, 102, 'buy'), { filled: 2, avg: 100.5 }); // 103 is beyond the limit
});

test('fees decide the venue: the raw-cheaper book loses after its taker fee', () => {
  // Pacifica asks 100.00 at 10 bps -> 100.100 all-in; Phoenix asks 100.05 at 3.5 bps -> 100.0850175 all-in.
  const r = route('SOL', 'buy', 1, [book('pacifica', 99.99, [[100, 5]], 10), book('phoenix', 99.99, [[100.05, 5]], 3.5)], 50);
  assert.equal(r.chosen, 'phoenix');
  close(r.quotes[0]!.effectivePrice!, 100.1);
  close(r.quotes[1]!.effectivePrice!, 100.0850175);
  close(r.savedBps!, ((100.1 - 100.0850175) / 100.1) * 10_000); // against the worst complete venue
});

test('a venue that cannot fill the whole size within slippage is not chosen', () => {
  // Pacifica is cheaper but holds 1 unit before the 50 bps limit; Phoenix fills 2.
  const r = route('SOL', 'buy', 2, [book('pacifica', 99.9, [[100, 1], [110, 9]], 4), book('phoenix', 99.9, [[100.2, 5]], 3.5)], 50);
  assert.equal(r.quotes[0]!.complete, false);
  assert.equal(r.quotes[0]!.fillable, 1);
  assert.equal(r.chosen, 'phoenix');
  assert.equal(r.savedBps, 0); // the only complete venue
});

test('a stale venue is priced but not chosen; nothing complete and tradable means no route', () => {
  const books = [book('pacifica', 99.9, [[100, 5]], 4, false), book('phoenix', 99.9, [[100.2, 5]], 3.5)];
  assert.equal(route('SOL', 'buy', 1, books, 50).chosen, 'phoenix');
  const none = route('SOL', 'buy', 1, [books[0]!], 50);
  assert.equal(none.chosen, null);
  assert.equal(none.savedBps, null);
});

test('a sell picks the highest all-in price', () => {
  const bids = (venue: VenueBook['venue'], price: number, fee: number): VenueBook => ({
    venue,
    bids: [{ price, size: 5 }],
    asks: [{ price: price + 0.1, size: 5 }],
    takerFeeBps: fee,
    tradable: true,
  });
  const r = route('BTC', 'sell', 1, [bids('pacifica', 100, 4), bids('phoenix', 100, 3.5)], 50);
  assert.equal(r.chosen, 'phoenix'); // same bid, lower fee keeps more
  close(r.savedBps!, ((100 * (1 - 0.00035) - 100 * (1 - 0.0004)) / (100 * (1 - 0.0004))) * 10_000);
});

test('paper fill: volume-weighted price plus taker fee; PnL realises when a position shrinks or flips', () => {
  const acct = newPaperVenue(1000);
  const r = route('SOL', 'buy', 2, [book('pacifica', 99.9, [[100, 1], [101, 1]], 4)], 300);
  assert.equal(r.quotes[0]!.avgPrice, 100.5);

  applyFill(acct, 'SOL', 'buy', 2, 100.5, 4); // fee 2 × 100.5 × 4 bps = 0.0804
  close(acct.cash, 1000 - 0.0804);
  assert.deepEqual(acct.positions, [{ sym: 'SOL', size: 2, entryPrice: 100.5 }]);

  const { realized } = applyFill(acct, 'SOL', 'sell', 1, 110.5, 4); // +10 realised, fee 0.0442
  close(realized, 10);
  close(acct.cash, 1000 - 0.0804 + 10 - 0.0442);
  assert.deepEqual(acct.positions, [{ sym: 'SOL', size: 1, entryPrice: 100.5 }]);

  applyFill(acct, 'SOL', 'sell', 3, 90.5, 0); // closes 1 at -10, opens 2 short at 90.5
  assert.deepEqual(acct.positions, [{ sym: 'SOL', size: -2, entryPrice: 90.5 }]);
  close(acct.cash, 1000 - 0.0804 + 10 - 0.0442 - 10);
});

// ── Security and venue formats ───────────────────────────────────────────────
import { b58decode, b58encode, keypairFromSeed, open as openBox, parseSecret, seal, verifyEd25519 } from '../server/crypto.ts';
import { signedMessage } from '../server/venues/pacifica-live.ts';
import { clampSettings, gate, RiskError, DEFAULTS } from '../server/engine/risk.ts';

test('base58 round-trips and keeps leading zeros; keys in wallet formats sign and verify; damaged keys are refused', () => {
  const bytes = Uint8Array.from([0, 0, 1, 2, 255, 128, 7]);
  assert.deepEqual(b58decode(b58encode(bytes)), bytes);
  assert.equal(b58encode(new Uint8Array(32)), '1'.repeat(32));
  const seed = new Uint8Array(32).fill(7);
  const kp = keypairFromSeed(seed);
  const full = Uint8Array.from([...seed, ...kp.publicKey]);
  for (const s of [b58encode(seed), b58encode(full), JSON.stringify([...full])]) assert.equal(parseSecret(s).address, kp.address);
  const msg = new TextEncoder().encode('Sign in to Flume.');
  assert.ok(verifyEd25519(msg, kp.sign(msg), kp.publicKey));
  assert.ok(!verifyEd25519(msg, kp.sign(new TextEncoder().encode('other')), kp.publicKey));
  const damaged = Uint8Array.from(full);
  damaged[40]! ^= 1; // public half no longer matches the seed
  assert.throws(() => parseSecret(b58encode(damaged)));
});

test('the vault opens with its key and refuses a wrong one', () => {
  const key = new Uint8Array(32).fill(1);
  const sealed = seal(key, new TextEncoder().encode('agent secret'));
  assert.equal(new TextDecoder().decode(openBox(key, sealed)), 'agent secret');
  assert.throws(() => openBox(new Uint8Array(32).fill(2), sealed));
});

test("Pacifica's signed message sorts keys at every level and is compact", () => {
  const m = signedMessage('create_market_order', { symbol: 'SOL', side: 'bid', amount: '0.10', reduce_only: false, slippage_percent: '0.5', client_order_id: 'x' }, 1796601511765);
  assert.equal(m, '{"data":{"amount":"0.10","client_order_id":"x","reduce_only":false,"side":"bid","slippage_percent":"0.5","symbol":"SOL"},"expiry_window":30000,"timestamp":1796601511765,"type":"create_market_order"}');
});

test('risk gate: limits refuse opening orders in order, closes pass, settings clamp to caps', () => {
  const base = { size: 1, notionalUsd: 100, reduceOnly: false, bookAgeMs: 100, settings: { ...DEFAULTS }, lossTodayUsd: 0, grossAfterUsd: 100, sym: 'SOL', slippageBps: 50, availableUsd: 1000 };
  assert.doesNotThrow(() => gate(base));
  assert.throws(() => gate({ ...base, notionalUsd: 500 }), /This order is 500 USD; your limit per order is 250 USD\./);
  assert.throws(() => gate({ ...base, settings: { ...DEFAULTS, killed: { reason: 'manual', at: 1 } } }), /Trading is stopped \(Kill\)/);
  assert.throws(() => gate({ ...base, lossTodayUsd: 50 }), /Today's loss limit of 50 USD is reached/);
  assert.throws(() => gate({ ...base, bookAgeMs: 12_000 }), /stale/);
  // a reduce-only close passes the Kill, the loss limit and the size limits, but not stale data
  assert.doesNotThrow(() => gate({ ...base, reduceOnly: true, notionalUsd: 5000, lossTodayUsd: 999, settings: { ...DEFAULTS, killed: { reason: 'manual', at: 1 } } }));
  assert.throws(() => gate({ ...base, reduceOnly: true, bookAgeMs: null }), RiskError);
  const s = clampSettings({ maxOrderUsd: 9e9, leverage: 50, slippageBps: 0 }, { orderUsd: 1000, positionUsd: 5000, dailyLossUsd: 200 });
  assert.deepEqual([s.maxOrderUsd, s.leverage, s.slippageBps], [1000, 20, 1]);
});

import { paperClient } from '../server/venues/paper.ts';
test('paper post-only: refused if it would cross; rests, then fills at its price with the maker fee when the book crosses', async () => {
  const book = { bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 10 }], at: Date.now() };
  const feed = { venue: 'pacifica', start() {}, live: () => true, book: () => book, ticker: () => undefined, fees: () => ({ takerBps: 4, makerBps: 1.5 }), lot: () => 0.01, tick: () => 0.01, candles: async () => [], trades: async () => [] } as any;
  const acct = newPaperVenue(1000);
  const c = paperClient('pacifica', feed, acct, () => {});
  const fills: any[] = [];
  c.onFill((f) => fills.push(f));
  await assert.rejects(c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'limit', price: 101, postOnly: true, slippageBps: 50, clientId: 'a' }));
  assert.equal((await c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'limit', price: 100, postOnly: true, slippageBps: 50, clientId: 'b' })).status, 'resting');
  book.asks = [{ price: 100, size: 5 }]; // the real book trades through 100
  await c.connect();
  await new Promise((r) => setTimeout(r, 600));
  c.close();
  assert.equal(fills.length, 1);
  assert.equal(fills[0].liquidity, 'maker');
  assert.equal(fills[0].price, 100);
  close(fills[0].fee, 100 * 1.5e-4);
  assert.deepEqual(acct.positions, [{ sym: 'SOL', size: 1, entryPrice: 100 }]);
});

test('paper rounds as live does: size floors to the lot, the limit price rounds to the tick; a crossing GTC takes the book', async () => {
  const book = { bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 0.5 }, { price: 102, size: 10 }], at: Date.now() };
  const feed = { venue: 'pacifica', start() {}, live: () => true, book: () => book, ticker: () => undefined, fees: () => ({ takerBps: 4, makerBps: 1.5 }), lot: () => 0.01, tick: () => 0.01, candles: async () => [], trades: async () => [] } as any;
  const acct = newPaperVenue(1000);
  const c = paperClient('pacifica', feed, acct, () => {});
  const fills: any[] = [];
  c.onFill((f) => fills.push(f));
  await c.place({ sym: 'SOL', side: 'buy', size: 0.123456, type: 'market', slippageBps: 300, clientId: 'm' });
  assert.equal(fills[0].size, 0.12);
  await assert.rejects(c.place({ sym: 'SOL', side: 'buy', size: 0.004, type: 'market', slippageBps: 300, clientId: 'z' }), /lot/);
  await c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'limit', price: 100.004, postOnly: true, slippageBps: 50, clientId: 'r' });
  assert.equal(c.state()!.orders[0]!.price, 100);
  // GTC through the ask: the 0.5 at 101 fills now as a taker; the other 0.5 rests at 101.5
  assert.equal((await c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'limit', price: 101.5, postOnly: false, slippageBps: 50, clientId: 'g' })).status, 'resting');
  assert.deepEqual([fills[1].price, fills[1].size, fills[1].liquidity], [101, 0.5, 'taker']);
  close(fills[1].fee, 0.5 * 101 * 4e-4);
  assert.equal(c.state()!.orders.find((o) => o.ref === 'g')!.size, 0.5);
  // a whole position closes at its own size, even off the lot (opened before paper rounded)
  acct.positions = [{ sym: 'SOL', size: 0.123456, entryPrice: 100 }];
  await c.place({ sym: 'SOL', side: 'sell', size: 0.123456, type: 'market', reduceOnly: true, slippageBps: 300, clientId: 'c' });
  assert.deepEqual(acct.positions, []);
});

test('sign-in: the message names the domain and nonce; base58 and base64 signatures verify; a nonce works once; a wrong signer fails', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/flume-test-`);
  const auth = await import('../server/auth.ts');
  const kp = keypairFromSeed(new Uint8Array(32).fill(9));
  const sign = (m: string) => kp.sign(new TextEncoder().encode(m));
  const a = auth.nonce(kp.address);
  assert.match(a.message, /^localhost:8787 wants you to sign in with your Solana account:\n/);
  assert.match(a.message, new RegExp(`Nonce: ${a.nonce}\\n`));
  assert.match(a.nonce, /^[A-Za-z0-9]{8,}$/); // wallets reject a SIWS nonce with any other character
  assert.doesNotMatch(a.message, /Chain ID/); // wallets refuse a Chain ID that differs from their own network
  assert.equal(auth.verifySignIn(a.nonce, b58encode(sign(a.message))).user.wallet, kp.address);
  assert.throws(() => auth.verifySignIn(a.nonce, b58encode(sign(a.message))), /unknown or was already used/);
  const b = auth.nonce(kp.address);
  assert.ok(auth.verifySignIn(b.nonce, Buffer.from(sign(b.message)).toString('base64')).token);
  const c = auth.nonce(kp.address);
  const other = keypairFromSeed(new Uint8Array(32).fill(3));
  assert.throws(() => auth.verifySignIn(c.nonce, b58encode(other.sign(new TextEncoder().encode(c.message)))), /does not match the wallet/);
});

import { clampSize, firstJsonObject, leanOf, ruleRead, scalpExits, scalpSignal, smartMoneyOf, trendOf, withMarket } from '../server/engine/agent.ts';
test('agent rules: trend by the 20-bar EMA, a dip 2 ranges under it in an uptrend triggers a long, exits 3 ranges out', () => {
  const bar = (i: number, close: number, range = 1) => ({ time: i * 60, open: close, high: close + range / 2, low: close - range / 2, close, volume: 0 });
  const up = Array.from({ length: 60 }, (_, i) => bar(i, 100 + i * 0.1));
  assert.equal(trendOf(up), 'bullish');
  assert.equal(trendOf(up.map((b, i) => bar(i, 200 - b.close))), 'bearish');
  assert.equal(withMarket('long', 'bullish'), true);
  assert.equal(withMarket('short', 'bullish'), false);
  assert.equal(withMarket('long', 'mixed'), false);
  assert.equal(scalpSignal(up, 'long'), null); // no dip
  const dip = [...up.slice(0, -1), bar(59, 101)]; // about 2.7 ranges under the average
  const sig = scalpSignal(dip, 'long');
  assert.ok(sig && sig.why.includes('a dip in an uptrend'));
  assert.equal(scalpSignal(dip, 'short'), null);
  assert.deepEqual(scalpExits('long', 100, 1), { tp: 103, sl: 97 });
  assert.deepEqual(scalpExits('short', 100, 1), { tp: 97, sl: 103 });
});

import { replay } from '../scripts/agent-replay.ts';
test('agent replay: a dip in an uptrend takes the target; a bar touching both stop and target counts as a stop', () => {
  const bar = (i: number, close: number, range = 1) => ({ time: i * 60, open: close, high: close + range / 2, low: close - range / 2, close, volume: 0 });
  const up = Array.from({ length: 60 }, (_, i) => bar(i, 100 + i * 0.1));
  const d1 = up.map((b, k) => ({ ...b, time: -86_400 * (61 - k) })); // closed long before the first bar
  const h4 = up.map((b, k) => ({ ...b, time: -14_400 * (61 - k) }));
  const dip = [...up.slice(0, -1), bar(59, 101)];
  const { tp, sl } = scalpExits('long', 101, scalpSignal(dip, 'long')!.atr);
  const win = replay([...dip, { ...bar(60, 102), high: tp + 0.5 }], d1, h4, 'long', 60, 4);
  assert.equal(win.length, 1);
  assert.equal(win[0]!.by, 'target');
  close(win[0]!.grossBps, (tp / 101 - 1) * 1e4);
  const both = replay([...dip, { ...bar(60, 101), high: tp + 0.5, low: sl - 0.5 }], d1, h4, 'long', 60, 4);
  assert.deepEqual([both[0]!.by, Math.round(both[0]!.grossBps)], ['stop', Math.round((sl / 101 - 1) * 1e4)]);
  assert.equal(replay([...dip, { ...bar(60, 102), high: tp + 0.5 }], d1, h4, 'short', 60, 4).length, 0); // the gate: short against a bullish D1/H4
});

import { indicators, sim, strategies } from '../scripts/strategy-replay.ts';
test('strategy replay: a breakout trails 3 ATR under the best close, and leaves when D1/H4 stop agreeing', () => {
  const bar = (i: number, close: number) => ({ time: i * 3600, open: close, high: close + 0.5, low: close - 0.5, close, volume: 0 });
  const flat = Array.from({ length: 61 }, (_, i) => bar(i, 100));
  // breaks out at 61, runs to 110, then bar 64 opens at 107 and falls through the trail
  const run = [...flat, bar(61, 102), bar(62, 106), bar(63, 110), { time: 64 * 3600, open: 107, high: 107.5, low: 104, close: 104.5, volume: 0 }];
  const x = indicators(run);
  const up = run.map(() => 'bullish' as const);
  const [t] = sim(run, x, up, 3600, 'long', strategies(run, x).breakout!);
  const trail = 110 - 3 * x.atr[63]!; // set at bar 63's close
  assert.ok(t && trail > 104 && trail < 107, `trail ${trail}`);
  close(t.gross, (trail / 102 - 1) * 1e4);
  const turn = up.map((g, i) => (i >= 63 ? ('mixed' as const) : g));
  const [g] = sim(run, x, turn, 3600, 'long', strategies(run, x).breakout!);
  close(g!.gross, (110 / 102 - 1) * 1e4); // out at bar 63's close, the first bar D1/H4 no longer agree
});

test('scalp indicators: Supertrend turns with the move, Stochastic stays in 0..100, VWAP starts again each UTC day', () => {
  const bar = (i: number, close: number, volume = 1) => ({ time: i * 3600, open: close, high: close + 0.5, low: close - 0.5, close, volume });
  const bars = [...Array.from({ length: 40 }, (_, i) => bar(i, 140 - i)), ...Array.from({ length: 40 }, (_, i) => bar(40 + i, 101 + 2 * i))];
  const x = indicators(bars);
  assert.equal(x.trend[39], -1); // falling
  assert.equal(x.trend[79], 1); // rising again
  assert.ok([...x.stochK].every((k) => k >= 0 && k <= 100));
  assert.ok(x.stochK[39]! < 20 && x.stochK[79]! > 80);
  close(x.vwap[24]!, bars[24]!.close); // the first bar of day two: its own typical price
  assert.ok(x.ema9[79]! > x.ema21[79]!);
});

import { makerSim } from '../scripts/maker-replay.ts';
test('maker replay: the resting bid fills only when traded through, its own minute cannot take the target, the target pays maker', () => {
  const m = (min: number, o: number, h: number, l: number, c: number) => ({ time: min * 60, open: o, high: h, low: l, close: c, volume: 1 });
  // 61 flat 5m signal bars at 100 with a 1-wide range, then the 1m path after the last close (minute 305).
  const sig = Array.from({ length: 61 }, (_, i) => ({ time: i * 300 - 300 * 61 + 305 * 60 - 300, open: 100, high: 100.5, low: 99.5, close: i === 60 ? 100.2 : 100, volume: 1 }));
  const x = indicators(sig);
  const up = sig.map(() => 'bullish' as const);
  const a = x.atr[60]!, limit = 100.2 - 0.5 * a, tp = limit + 0.5 * a;
  const v = { k: 0.5, t: 0.5, s: 1.5 };
  const costs = { maker: 1.5, taker: 5 };
  const T = sig[60]!.time + 300;
  const at = (k: number) => T / 60 + k;
  // touches the limit but does not trade through it, then trades through (and past the target in the same minute), then the target
  const path = [m(at(0), 100.2, 100.3, limit, 100.1), m(at(1), 100.1, tp + 1, limit - 0.01, 100), m(at(2), 100, tp + 0.01, 99.99, tp)];
  const [t] = makerSim(path, sig, x, up, 300, 'long', v, true, costs);
  assert.ok(t, 'one scalp');
  close(t.gross, (tp / limit - 1) * 1e4);
  assert.equal(t.cost, 3); // maker in, maker out
  // the same path entered at market on the close: taker in
  const [mk] = makerSim(path, sig, x, up, 300, 'long', v, false, costs);
  assert.equal(mk!.cost, 6.5);
});

test('governor bounds: size stays in 0..1 and rises at most 0.25 a review; the reply JSON is found however it is wrapped', () => {
  assert.equal(clampSize(1.5, 1), 1);
  assert.equal(clampSize(-1, 1), 0);
  assert.equal(clampSize(1, 0.25), 0.5);
  assert.equal(clampSize(0.3, 1), 0.3);
  assert.deepEqual(firstJsonObject('```json\n{"market":"SOL","size_mult":0.5,"reason":"x"}\n``` done'), { market: 'SOL', size_mult: 0.5, reason: 'x' });
});

import { valuation } from '../server/venues/paper.ts';
test('paper margin: each market at its own leverage, the account default for the rest', () => {
  const acct = { cash: 1000, positions: [{ sym: 'SOL', size: 10, entryPrice: 100 }, { sym: 'BTC', size: 0.01, entryPrice: 50_000 }], leverage: { SOL: 10 } };
  const v = valuation(acct, () => null, 5); // marks fall back to entry: SOL $1,000 at 10x, BTC $500 at the default 5x
  close(v.available, 1000 - 100 - 100);
  close(v.gross, 1500);
});

test('smart money: a Nansen perp-screener row, its lean, and the rule read that mentions it', () => {
  const sm = smartMoneyOf({
    token_symbol: 'SOL',
    current_smart_money_position_longs_usd: 6_000_000,
    current_smart_money_position_shorts_usd: -2_000_000, // Nansen signs shorts negative
    smart_money_longs_count: 40,
    smart_money_shorts_count: 12,
    net_position_change: -350_000,
  });
  assert.deepEqual(sm, { longsUsd: 6e6, shortsUsd: 2e6, longs: 40, shorts: 12, net24hUsd: -350_000, lean: 'long' });
  assert.equal(leanOf(4, 6), 'short');
  assert.equal(leanOf(5, 5), 'balanced');
  assert.equal(leanOf(0, 0), 'balanced'); // nothing open
  assert.equal(smartMoneyOf({}).lean, 'balanced'); // missing fields read as zero
  const t = { d1: 'bullish', h4: 'bullish', h1: 'bullish' } as const;
  assert.match(ruleRead('SOL', t, 'bullish', sm), /lines up on all three\. Smart money leans long, with 75% of its open notional long\.$/);
  assert.doesNotMatch(ruleRead('SOL', t, 'bullish'), /Smart money/);
});

test("a dead feed's last mid does not set the price limit (QA #1)", () => {
  // Pacifica's feed died with SOL at 150; Phoenix is live at 140. Closing a long on Phoenix must still fill there.
  const books = [book('pacifica', 149.9, [[150.1, 5]], 4, false), book('phoenix', 139.9, [[140.1, 5]], 3.5)];
  const r = route('SOL', 'sell', 1, books, 150);
  assert.equal(r.chosen, 'phoenix');
  close(r.limit!, 140 * (1 - 0.015));
});

test('base58 refuses an over-long string before decoding it (QA #9)', () => {
  const longest = b58encode(new Uint8Array(64).fill(255)); // a signature or secret key: 88 characters at most
  assert.equal(longest.length, 88);
  assert.equal(b58decode(longest).length, 64);
  const t = performance.now();
  assert.throws(() => b58decode('z'.repeat(60_000)), /not base58/);
  assert.ok(performance.now() - t < 50, 'refused without decoding');
});

test('a non-numeric operator cap stops the server at startup (QA #8)', () => {
  const config = new URL('../server/config.ts', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(config)})`], {
    env: { ...process.env, FLUME_MODE: 'paper', CAP_ORDER_USD: '1,000' },
    encoding: 'utf8',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CAP_ORDER_USD must be a plain number, got "1,000"/);
});

test("the venues' deposit and withdrawal records, shaped as mainnet answers them, only since the day's first reading (QA #5)", async () => {
  const { pacificaLive } = await import('../server/venues/pacifica-live.ts');
  const { phoenixLive } = await import('../server/venues/phoenix-live.ts');
  const since = Date.parse('2026-12-08T09:00:00Z');
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z';
  const pages: Record<string, unknown> = {
    // Pacifica, newest first, amounts signed. A deposit of 120 over the cap: 20 into the balance, 100 pending until
    // its deposit_release. The old deposit is before `since`.
    [`balance/history?account=W&start_time=${since}&limit=100`]: {
      success: true,
      data: [
        { event_type: 'withdraw', amount: '-300', balance: '0', pending_balance: '0', created_at: since + 5_000 },
        { event_type: 'deposit_release', amount: '100', balance: '300', pending_balance: '0', created_at: since + 3_100 },
        { event_type: 'deposit', amount: '20', balance: '200', pending_balance: '100', created_at: since + 3_000 },
      ],
      has_more: true,
      next_cursor: 'c2',
    },
    'cursor=c2': { success: true, data: [{ event_type: 'subaccount_transfer', amount: '-50', created_at: since + 1_000 }, { event_type: 'deposit', amount: '999', created_at: since - 1_000 }], has_more: true, next_cursor: 'c3' },
    // Phoenix, newest first; a transfer has no USD value, only base units. A SOL deposit (as mainnet shows one) is
    // collateral the day values at both ends, not a transfer.
    'collateral-history-v2?pdaIndex=0&limit=100': {
      data: [
        { category: 'withdrawal', symbol: 'USDC', amount: -200_000_000, valueUsd: '-200', timestamp: iso(since + 5_000), traderSubaccountIndex: 0 },
        { category: 'deposit', symbol: 'SOL', amount: 500000000, valueUsd: 29.64, timestamp: iso(since + 4_000), traderSubaccountIndex: 0 },
        // A USDC → SOL swap: the USDC leaves the USD part as the SOL enters the collateral. Neither is a result.
        { category: 'swap', symbol: 'USDC', amount: -30_000_000, valueUsd: null, timestamp: iso(since + 3_500), traderSubaccountIndex: 0 },
        { category: 'swap', symbol: 'SOL', amount: 500000000, valueUsd: null, timestamp: iso(since + 3_500), traderSubaccountIndex: 0 },
        { category: 'transfer', symbol: 'USDC', amount: 50_000_000, valueUsd: null, timestamp: iso(since + 2_000), traderSubaccountIndex: 0 },
        { category: 'deposit', symbol: 'USDC', amount: 75_000_000, valueUsd: '75', timestamp: iso(since - 10_000), traderSubaccountIndex: 0 },
      ],
      hasMore: false,
    },
  };
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    const key = Object.keys(pages).find((k) => String(url).endsWith(k));
    return new Response(JSON.stringify(key ? pages[key] : { error: 'not mocked' }), { status: key ? 200 : 404 });
  }) as typeof fetch;
  try {
    const pac = pacificaLive({ network: 'mainnet', wallet: 'W', agent: keypairFromSeed(new Uint8Array(32)), builderCode: null });
    assert.equal(await pac.transfers!(since), -300 + 100 + 20 - 50);
    assert.equal(asked.length, 2, 'stops at the first page older than since');
    const phx = phoenixLive({ wallet: 'W', delegateSecret: new Uint8Array(64), feePayerSecret: null, mid: () => null, markets: [] });
    assert.equal(await phx.transfers!(since), -200 - 30 + 50);
  } finally {
    globalThis.fetch = real;
  }
});

// ── QA group B: venue clients ─────────────────────────────────────────────────
import { pacificaLive, pacificaPost, pacificaRead } from '../server/venues/pacifica-live.ts';
import { VenueError } from '../server/venues/types.ts';

/** Answer every Pacifica request from `reply`, keeping the requests made. */
function stubFetch(reply: (url: string) => [number, unknown]) {
  const real = globalThis.fetch;
  const calls: { url: string; body: any }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    const [status, body] = reply(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

test('Pacifica: an order placed outside Flume is cancelled by its order id, a Flume order by its client id', async () => {
  const f = stubFetch((url) => [200, { success: true, data: url.includes('/orders?') ? [{ order_id: 42, symbol: 'SOL', side: 'bid', initial_amount: '1', price: '90' }, { order_id: 43, client_order_id: 'c-1', symbol: 'SOL', side: 'bid', initial_amount: '1', price: '90' }] : url.includes('/positions?') ? [] : {} }]);
  try {
    const c = pacificaLive({ network: 'testnet', wallet: 'W', agent: keypairFromSeed(new Uint8Array(32).fill(1)), builderCode: null });
    const s = await c.refresh();
    assert.deepEqual(s.orders.map((o) => [o.ref, o.external]), [['42', true], ['c-1', false]]);
    await c.cancel('SOL', '42');
    assert.equal(f.calls.at(-1)!.body.order_id, 42);
    assert.equal(f.calls.at(-1)!.body.client_order_id, undefined);
    await c.cancel('SOL', 'c-1');
    assert.equal(f.calls.at(-1)!.body.client_order_id, 'c-1');
  } finally {
    f.restore();
  }
});

test("Pacifica: a scalp's stop and target go to /positions/tpsl on the closing side, on the tick and lot, fired at the mark", async () => {
  const f = stubFetch((url) => [200, url.includes('/info') ? { success: true, data: [{ symbol: 'SOL', lot_size: '0.01', tick_size: '0.01', min_order_size: '10', max_leverage: '20' }] } : { success: true }]);
  try {
    const c = pacificaLive({ network: 'testnet', wallet: 'W', agent: keypairFromSeed(new Uint8Array(32).fill(2)), builderCode: null });
    await c.setStops!({ sym: 'SOL', side: 'sell', size: 1.237, tp: 103.456, sl: 96.991, tpId: 't-1', slId: 's-1' });
    const call = f.calls.find((x) => x.url.endsWith('/positions/tpsl'))!;
    assert.equal(call.body.side, 'ask'); // a long's exits sell
    assert.deepEqual(call.body.take_profit, { stop_price: '103.46', client_order_id: 't-1', trigger_price_type: 'mark_price', amount: '1.23' });
    assert.deepEqual(call.body.stop_loss, { stop_price: '96.99', client_order_id: 's-1', trigger_price_type: 'mark_price', amount: '1.23' });
    assert.equal(call.body.agent_wallet, keypairFromSeed(new Uint8Array(32).fill(2)).address);
    await c.cancelStop!('SOL', 's-1');
    assert.ok(f.calls.at(-1)!.url.endsWith('/orders/stop/cancel'));
    assert.equal(f.calls.at(-1)!.body.client_order_id, 's-1');
  } finally {
    f.restore();
  }
});

test('Pacifica: stop orders list with their trigger, cancel on the stop path, and the Kill takes them too', async () => {
  const stop = { order_id: 7, client_order_id: 's-9', symbol: 'SOL', side: 'ask', initial_amount: '1', price: '0', stop_price: '95', order_type: 'stop_loss_market', reduce_only: true };
  const target = { ...stop, order_id: 8, client_order_id: 't-9', stop_price: '105', order_type: 'take_profit_market' }; // as Pacifica lists one live
  const f = stubFetch((url) => [200, { success: true, data: url.includes('/orders?') ? [stop, target] : url.includes('/positions?') ? [] : {} }]);
  try {
    const c = pacificaLive({ network: 'testnet', wallet: 'W', agent: keypairFromSeed(new Uint8Array(32).fill(3)), builderCode: null });
    const s = await c.refresh();
    assert.deepEqual(s.orders.map((o) => [o.ref, o.trigger, o.price, o.reduceOnly]), [['s-9', 95, 95, true], ['t-9', 105, 105, true]]);
    await c.cancel('SOL', 's-9');
    assert.ok(f.calls.at(-1)!.url.endsWith('/orders/stop/cancel'));
    await c.cancel('SOL', 't-9');
    assert.ok(f.calls.at(-1)!.url.endsWith('/orders/stop/cancel'), 'a take-profit cancels on the stop path too');
    const before = f.calls.length;
    await c.cancelAll();
    assert.ok(f.calls.some((x) => x.url.endsWith('/orders/cancel_all')));
    assert.deepEqual(f.calls.slice(before).filter((x) => x.url.endsWith('/orders/stop/cancel')).map((x) => x.body.client_order_id).sort(), ['s-9', 't-9'], 'stop and target go with the Kill');
  } finally {
    f.restore();
  }
});

test('Pacifica: only a signed request refused for its key revokes it; any other 401/403 is passing', async () => {
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: VenueError) => e.code);
  let answer: [number, unknown] = [401, { success: false, error: 'Unauthorized' }];
  const f = stubFetch(() => answer);
  try {
    assert.equal(await code(pacificaPost('testnet', '/orders/create', {})), 'unavailable');
    assert.equal(await code(pacificaRead('testnet', '/account?account=W')), 'unavailable');
    answer = [403, { success: false, error: 'Forbidden' }];
    assert.equal(await code(pacificaPost('testnet', '/orders/create', {})), 'unavailable');
    answer = [400, { success: false, error: 'Verification failed' }];
    assert.equal(await code(pacificaPost('testnet', '/orders/create', {})), 'revoked');
    assert.equal(await code(pacificaRead('testnet', '/account?account=W')), 'rejected', 'an unsigned read never revokes the key');
  } finally {
    f.restore();
  }
});

import { txFee } from '../server/venues/phoenix-live.ts';
test('Phoenix: the fee budgeted to empty the delegate is 5,000 lamports a signature plus priority on the unit limit', () => {
  assert.equal(txFee(1, 0), 5_000n);
  assert.equal(txFee(1, 1_000), 5_400n); // 1,000 µlamports × 400,000 units
  assert.equal(txFee(2, 1_001), 10_401n); // rounded up
});

test('paper reduce-only: resting closes fill only what the position holds when they fill; the rest is cancelled', async () => {
  const book = { bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 10 }], at: Date.now() };
  const feed = { venue: 'pacifica', start() {}, live: () => true, book: () => book, lot: () => 0.01, ticker: () => undefined, fees: () => ({ takerBps: 4, makerBps: 1.5 }), candles: async () => [], trades: async () => [] } as any;
  const acct = newPaperVenue(1000);
  const c = paperClient('pacifica', feed, acct, () => {});
  await c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'market', slippageBps: 300, clientId: 'open' });
  for (let i = 0; i < 5; i++) await c.place({ sym: 'SOL', side: 'sell', size: 1, type: 'limit', price: 102, postOnly: true, reduceOnly: true, slippageBps: 50, clientId: `close${i}` });
  assert.equal(c.state()!.orders.length, 5);
  book.bids = [{ price: 103, size: 10 }]; // the book trades through all five
  await c.connect();
  await new Promise((r) => setTimeout(r, 600));
  c.close();
  assert.deepEqual(acct.positions, [], 'flat, not 4 SOL short');
  assert.equal(c.state()!.orders.length, 0);
});

test("paper stops: a long's target fires upward and its stop downward, each closing only what is held, under its own id", async () => {
  const book = { bids: [{ price: 99, size: 10 }], asks: [{ price: 101, size: 10 }], at: Date.now() };
  const feed = { venue: 'pacifica', start() {}, live: () => true, book: () => book, lot: () => 0.01, ticker: () => undefined, fees: () => ({ takerBps: 4, makerBps: 1.5 }), candles: async () => [], trades: async () => [] } as any;
  const acct = newPaperVenue(1000);
  const c = paperClient('pacifica', feed, acct, () => {});
  const fills: { orderRef: string | null; side: string }[] = [];
  c.onFill((f) => fills.push(f));
  const quote = (m: number) => Object.assign(book, { bids: [{ price: m - 0.1, size: 10 }], asks: [{ price: m + 0.1, size: 10 }] });
  const tick = () => new Promise((r) => setTimeout(r, 600));
  await assert.rejects(c.setStops!({ sym: 'SOL', side: 'sell', size: 1, tp: 105, sl: 95, tpId: 'tp-0', slId: 'sl-0' }), /Position not found/);
  await c.connect();
  try {
    await c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'market', slippageBps: 300, clientId: 'open-1' });
    await c.setStops!({ sym: 'SOL', side: 'sell', size: 1, tp: 105, sl: 95, tpId: 'tp-1', slId: 'sl-1' });
    assert.deepEqual(c.state()!.orders.map((o) => [o.ref, o.trigger]), [['tp-1', 105], ['sl-1', 95]]);
    quote(104.9);
    await tick();
    assert.equal(fills.length, 1, 'under the target: nothing fires');
    quote(105.1);
    await tick();
    assert.deepEqual(fills.at(-1), { ...fills.at(-1), orderRef: 'tp-1', side: 'sell' });
    assert.deepEqual(acct.positions, []);
    await c.cancelStop!('SOL', 'sl-1');
    assert.equal(c.state()!.orders.length, 0);

    quote(100);
    await c.place({ sym: 'SOL', side: 'buy', size: 1, type: 'market', slippageBps: 300, clientId: 'open-2' });
    await c.setStops!({ sym: 'SOL', side: 'sell', size: 1, tp: 105, sl: 95, tpId: 'tp-2', slId: 'sl-2' });
    quote(94.9);
    await tick();
    assert.equal(fills.at(-1)!.orderRef, 'sl-2');
    assert.deepEqual(acct.positions, []);
  } finally {
    c.close();
  }
});

import { api, ApiError } from '../web/src/api.ts';

test('web api: a failure without Flume\'s JSON (a proxy 502) is not a refusal; Flume\'s own error is', async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })) as typeof fetch;
    await assert.rejects(api('/orders', {}), (e) => !(e instanceof ApiError));
    globalThis.fetch = (async () => new Response(JSON.stringify({ message: 'Too small', field: 'size' }), { status: 400 })) as typeof fetch;
    await assert.rejects(api('/orders', {}), (e) => e instanceof ApiError && e.field === 'size');
  } finally {
    globalThis.fetch = real;
  }
});

import { phoenixFill } from '../server/venues/phoenix-live.ts';
test('Phoenix: a trades_v2 fill is booked at its size in SOL, not divided by the lot decimals again', () => {
  // Fields as Phoenix returned them on mainnet, 2026-12-08: a 0.23 SOL buy and the 0.47 SOL sell that closed it.
  const buy = phoenixFill({ marketSymbol: 'SOL', fillId: 'a', signature: 's1', timestamp: '2026-12-08T18:12:32Z', baseLotsDelta: '0.23', price: '60.97', fees: '0.004909', liquidity: 'taker' });
  assert.deepEqual([buy.side, buy.size, buy.price, buy.fee, buy.ts], ['buy', 0.23, 60.97, 0.004909, Date.parse('2026-12-08T18:12:32Z')]);
  const sell = phoenixFill({ marketSymbol: 'SOL', fillId: 'b', signature: 's2', timestamp: '2026-12-08T18:15:34Z', baseLotsDelta: '-0.47', price: '60.94', fees: '0.010025', liquidity: 'taker' });
  assert.deepEqual([sell.side, sell.size, sell.id], ['sell', 0.47, 'phoenix:b']);
});

import { phoenixLive } from '../server/venues/phoenix-live.ts';
test('Phoenix: free margin is collateral after its haircut; an answer without margin is no balance', async () => {
  // Read off mainnet, 2026-12-08: 0.5 SOL collateral, a 20% haircut, no position. `collateral` is micro-USD quote lots.
  const usd = (ui: string) => ({ value: String(Math.round(Number(ui) * 1e6)), decimals: 6, ui });
  let margin: object | undefined = { portfolioValue: usd('30.343093'), effectiveCollateral: usd('24.265093'), initialMargin: usd('0') };
  const f = stubFetch((url) =>
    url.includes('/view/exchange/markets') ? [200, [{ symbol: 'SOL', baseLotsDecimals: 2 }]]
    : [200, { snapshot: { subaccounts: [
        { subaccountIndex: 2, positions: [{ symbol: 'SOL', basePositionLots: '885', entryPriceUsd: usd('59') }] }, // isolated: listed first, never taken for the cross account
        { subaccountIndex: 0, collateral: '-46907', spotCollaterals: [{ symbol: 'SOL', balance: '500000000', decimals: 9 }], margin, positions: [{ symbol: 'SOL', basePositionLots: '-25', entryPriceUsd: usd('60.94') }] },
      ] } }],
  );
  try {
    const c = phoenixLive({ wallet: 'W', delegateSecret: new Uint8Array(64), feePayerSecret: null, mid: () => 60, markets: ['SOL'] });
    const s = await c.refresh();
    assert.deepEqual([s.equityUsd, s.availableUsd, s.positions[0]!.size, s.positions[0]!.entryPrice], [30.343093, 24.265093, -0.25, 60.94]);
    assert.equal(s.collateralUsd, 30, '0.5 SOL on deposit at the 60 mid');
    assert.deepEqual(s.unmanaged, [{ sym: 'SOL', size: 8.85, entryPrice: 59 }]);
    margin = undefined;
    await assert.rejects(c.refresh(), { code: 'unavailable' });
    assert.equal(c.state()!.equityUsd, 30.343093, 'the last state stays');
  } finally {
    f.restore();
  }
});

import { baseUnitsOf } from '../server/venues/phoenix-live.ts';
test('Phoenix: sizes floor to the lot, also where the lot decimals run negative', () => {
  assert.equal(baseUnitsOf(0.2376, 2), '0.23');
  assert.equal(baseUnitsOf(0.29, 2), '0.29', 'no float drift below a whole lot');
  assert.equal(baseUnitsOf(1.23456, 4), '1.2345');
  assert.equal(baseUnitsOf(250, -2), '200'); // PUMP: a lot of 100
  assert.equal(baseUnitsOf(99, -2), '0');
});

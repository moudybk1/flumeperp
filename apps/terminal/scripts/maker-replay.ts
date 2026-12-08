// npm run maker -- [--frames 5m,15m] [--maker 1.5] [--taker 5]
// Maker scalps for Agentic Trade, on Binance 1m prices (first: npm run binance-archive -- --interval 1m --from 2023-09
// --to 2025-08). Taker scalps cost 10 bps a round trip and every one tried lost (strategy-replay.ts); resting orders on
// Pacifica cost 1.5 bps a side. Same frame as the agent: the user's bias, only while D1 and H4 agree, one position.
// At each close of the signal chart (5m or 15m), while that close sits on the trend's side of EMA20, a post-only limit
// rests k ATR behind it until the next close; it fills only when a 1m bar trades through it, the fills a queue would
// give last, and the most adverse. A post-only target then rests t ATR ahead of the fill and a stop s ATR behind it,
// sent at market once a 1m bar reaches it. A minute that reaches both counts as the stop; the fill's own minute can stop
// it out but not reach the target. Out at market after 12 signal bars. Every target must clear the round trip 3 times.
// Variants fixed before any result: (k, t, s) = (0.25, 0.5, 1), (0.5, 0.5, 1.5), (1, 1, 1.5). Each is also run entering
// at market on the close, to show what the resting entry gives and takes.
// A variant passes if its net is above zero in SELECT (Sep 2023 to Aug 2024) and TEST (Sep 2024 to Aug 2025), the three
// markets together, and its whole-period mean clears its ±2se. Funding is not counted.
//
// Found on 9 Dec 2026, net bps a trade, whole period (±2se), 5m / 15m:
//   maker  (0.25, 0.5, 1)   -5.5 (±0.3) / -4.4 (±0.7)    market -8.1 / -7.8
//   maker  (0.5, 0.5, 1.5)  -5.8 (±0.5) / -5.0 (±1.0)    market -7.8 / -8.1
//   maker  (1, 1, 1.5)      -6.2 (±0.7) / -6.3 (±2.0)    market -8.4 / -8.3
// None passes. Resting cuts the cost from about 8 bps to about 4, but the fills come as the price runs on: before costs
// the maker scalps make -1 to -2.4 bps where the market entries make about 0. The entry has no edge at this horizon, and
// no way of filling it makes one. Even the best short-chart finalists, at a 4 bps round trip and no adverse fills, do
// not pass on Binance Jan 2020 to Aug 2025 (strategy-replay.ts).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { withMarket, type Bias, type MarketRead } from '../server/engine/agent.ts';
import type { Candle } from '../server/venues/feed.ts';
import { agg, candles } from './agent-replay.ts';
import { gates, indicators, type Trade } from './strategy-replay.ts';

export type Variant = { k: number; t: number; s: number };
type Costs = { maker: number; taker: number }; // a side, bps; taker with slippage

/** Every scalp one variant takes for one bias: signal bars `sig` (with `x` and `gate`), traded on the 1m bars `m1`. */
export function makerSim(m1: Candle[], sig: Candle[], x: ReturnType<typeof indicators>, gate: MarketRead[], frame: number, bias: Bias, v: Variant, resting: boolean, c: Costs): Trade[] {
  const long = bias === 'long', s = long ? 1 : -1, out: Trade[] = [];
  const entryCost = resting ? c.maker : c.taker;
  let j = 0;
  for (let i = 60; i < sig.length; i++) {
    const T = sig[i]!.time + frame; // this signal bar has closed
    while (j < m1.length && m1[j]!.time < T) j++;
    if (j >= m1.length) break;
    const a = x.atr[i]!, close = sig[i]!.close;
    if (!a || !withMarket(bias, gate[i]!) || s * (close - x.ema[i]!) <= 0) continue;
    if (v.t * a < (3 * close * (entryCost + c.maker)) / 10_000) continue; // the target would not clear the round trip 3 times
    let e = close, q = j, fill = -1;
    if (resting) {
      const limit = close - s * v.k * a;
      for (; q < m1.length && m1[q]!.time < T + frame; q++) if (s * (limit - (long ? m1[q]!.low : m1[q]!.high)) > 0) break;
      if (q >= m1.length || m1[q]!.time >= T + frame) continue; // not filled: placed again at the next close
      [e, fill] = [limit, q];
    }
    const tp = e + s * v.t * a, sl = e - s * v.s * a;
    const stop = (px: number) => s * (px - sl) <= 0, target = (px: number) => s * (px - tp) > 0;
    let exit = 0, atTarget = false, done = false;
    for (; q < m1.length; q++) {
      const b = m1[q]!, own = q === fill;
      if (!own && stop(b.open)) [exit, done] = [b.open, true];
      else if (!own && target(b.open)) [exit, done, atTarget] = [tp, true, true];
      else if (stop(long ? b.low : b.high)) [exit, done] = [sl, true];
      else if (!own && target(long ? b.high : b.low)) [exit, done, atTarget] = [tp, true, true];
      else if (b.time + 60 - T >= 12 * frame) [exit, done] = [b.close, true];
      if (done) break;
    }
    if (!done) break;
    out.push({ at: T * 1000, bars: Math.ceil((m1[q]!.time + 60 - T) / frame), gross: s * (exit / e - 1) * 1e4, cost: entryCost + (atTarget ? c.maker : c.taker) });
    const exitAt = m1[q]!.time + 60;
    while (i + 1 < sig.length && sig[i + 1]!.time + frame <= exitAt) i++; // to the bar the exit fell in; the loop then pauses one bar
    i++;
  }
  return out;
}

export const VARIANTS: Variant[] = [{ k: 0.25, t: 0.5, s: 1 }, { k: 0.5, t: 0.5, s: 1.5 }, { k: 1, t: 1, s: 1.5 }];
const SPLIT = Date.UTC(2024, 8, 1);

function stats(xs: Trade[]) {
  const net = xs.map((t) => t.gross - t.cost), n = xs.length;
  const mean = net.reduce((a, b) => a + b, 0) / (n || 1);
  const sd = Math.sqrt(net.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  return {
    trades: n,
    'win %': n ? Math.round((100 * net.filter((v) => v > 0).length) / n) : '-',
    'gross bps': n ? +(xs.reduce((a, t) => a + t.gross, 0) / n).toFixed(1) : '-',
    'cost bps': n ? +(xs.reduce((a, t) => a + t.cost, 0) / n).toFixed(1) : '-',
    'net bps': n ? +mean.toFixed(1) : '-',
    '±2se': n > 1 ? +((2 * sd) / Math.sqrt(n)).toFixed(1) : '-',
    'net sum %': +(net.reduce((a, b) => a + b, 0) / 100).toFixed(1),
  };
}

async function main() {
  const { values: a } = parseArgs({ options: { frames: { type: 'string', default: '5m,15m' }, maker: { type: 'string', default: '1.5' }, taker: { type: 'string', default: '5' } } });
  const costs: Costs = { maker: Number(a.maker), taker: Number(a.taker) };
  const frames = a.frames.split(',').map((f) => ({ '5m': 300, '15m': 900 })[f] ?? NaN);
  if (frames.some((f) => !f)) throw new Error('--frames from 5m,15m');
  const trades = new Map<string, Trade[]>();
  for (const sym of ['SOL', 'BTC', 'ETH']) {
    const m1: Candle[] = JSON.parse(readFileSync(`data/replay/binance-${sym}-1m.json`, 'utf8'));
    const from = m1[0]!.time * 1000;
    const d1 = await candles('binance', sym, '1d', from - 300 * 86_400_000), h4 = await candles('binance', sym, '4h', from - 300 * 14_400_000);
    for (const frame of frames) {
      const sig = agg(m1, frame), x = indicators(sig), gate = gates(sig, frame, d1, h4);
      for (const v of VARIANTS) {
        for (const resting of [true, false]) {
          const key = `${resting ? 'maker' : 'market'} k${v.k} t${v.t} s${v.s} ${frame / 60}m`;
          const xs = (['long', 'short'] as const).flatMap((b) => makerSim(m1, sig, x, gate, frame, b, v, resting, costs));
          trades.set(key, [...(trades.get(key) ?? []), ...xs]);
        }
      }
    }
  }
  console.log(`Binance 1m, Sep 2023 to Aug 2025 · maker ${costs.maker} bps a side, taker ${costs.taker} with slippage · SELECT to Aug 2024, TEST after`);
  console.table([...trades].flatMap(([key, xs]) => [
    { rule: key, period: 'SELECT', ...stats(xs.filter((t) => t.at < SPLIT)) },
    { rule: key, period: 'TEST', ...stats(xs.filter((t) => t.at >= SPLIT)) },
    { rule: key, period: 'ALL', ...stats(xs) },
  ]));
  console.log('net bps: a trade after costs, in bps of its notional. ±2se: a mean inside it is not told apart from zero.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

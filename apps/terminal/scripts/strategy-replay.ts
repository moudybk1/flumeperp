// npm run strategies -- [--venue pacifica|phoenix] [--cost 10] [--from 2025-09-01]
// Other entry and exit rules for Agentic Trade, replayed in the agent's frame: the user's bias, trades only while D1 and
// H4 agree with it, one position, one bar of pause after an exit. Candidates and parameters were fixed before any result:
//   dip       the agent's rules today: close 2 ATR past EMA20 against the trade, target and stop 3 ATR, 48 bars
//   pullback  previous close on the wrong side of EMA20, this one back on the trend side: target 3 ATR, stop 1.5 ATR, 48 bars
//   breakout  close beyond the prior 20-bar high (low for a short): stop 3 ATR, then 3 ATR under the best close since
//             entry, and out at the close once D1 and H4 stop agreeing
//   regime    in while D1 and H4 agree with the bias, out when they stop; no stop
// Rules are picked on SELECT (before 1 Jun 2026) and judged on TEST (from 1 Jun 2026). Funding is not counted.
//
// Found on 8 Dec 2026, net bps a trade at 10 bps a round trip, whole period (±2 standard errors):
//   Pacifica: dip 15m -13 (±7), pullback 15m -6 (±4), breakout 15m -2 (±9), breakout 1h +22 (±36), regime 1h +20 (±46)
//   Phoenix:  dip 15m -11 (±8), pullback 15m -8 (±4), breakout 15m +2 (±11), breakout 1h +31 (±43), regime 1h +12 (±50)
// Nothing was positive on SELECT. Breakout 1h and regime 1h lost on SELECT and gained on TEST: kept as the 1h candidate,
// not proven, until a longer history (years, several sideways markets) and funding say more.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { marketRead, trendOf, withMarket, type Bias, type MarketRead } from '../server/engine/agent.ts';
import type { Candle } from '../server/venues/feed.ts';
import { candles, type Venue } from './agent-replay.ts';

export function agg(bars: Candle[], sec: number): Candle[] {
  const out: Candle[] = [];
  for (const b of bars) {
    const t = Math.floor(b.time / sec) * sec;
    const last = out.at(-1);
    if (last && last.time === t) Object.assign(last, { high: Math.max(last.high, b.high), low: Math.min(last.low, b.low), close: b.close, volume: last.volume + b.volume });
    else out.push({ ...b, time: t });
  }
  return out;
}

/** EMA20, the agent's ATR (plain 14-bar mean of true ranges) and the prior 20 bars' high and low, per bar. */
export function indicators(bars: Candle[]) {
  const n = bars.length, ema = new Float64Array(n), atr = new Float64Array(n), hh = new Float64Array(n), ll = new Float64Array(n);
  let e = bars[0]?.close ?? 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i]!;
    ema[i] = e = e + (2 / 21) * (b.close - e);
    if (i >= 14) {
      let s = 0;
      for (let k = i - 13; k <= i; k++) {
        const c = bars[k]!, p = bars[k - 1]!.close;
        s += Math.max(c.high - c.low, Math.abs(c.high - p), Math.abs(c.low - p));
      }
      atr[i] = s / 14;
    }
    if (i >= 20) {
      let h = -Infinity, l = Infinity;
      for (let k = i - 20; k < i; k++) (h = Math.max(h, bars[k]!.high)), (l = Math.min(l, bars[k]!.low));
      hh[i] = h;
      ll[i] = l;
    }
  }
  return { ema, atr, hh, ll };
}
type Ind = ReturnType<typeof indicators>;

/** The D1/H4 read at each bar's close, from the last 300 closed bars of each, as the agent reads it. */
export function gates(bars: Candle[], frame: number, d1: Candle[], h4: Candle[]): MarketRead[] {
  let di = 0, hi = 0, key = '', g: MarketRead = 'mixed';
  return bars.map((b) => {
    const t = b.time + frame;
    while (di < d1.length && d1[di]!.time + 86_400 <= t) di++;
    while (hi < h4.length && h4[hi]!.time + 14_400 <= t) hi++;
    if (key !== `${di}:${hi}`) {
      key = `${di}:${hi}`;
      g = marketRead(trendOf(d1.slice(Math.max(0, di - 300), di)), trendOf(h4.slice(Math.max(0, hi - 300), hi)));
    }
    return g;
  });
}

type Plan = { stop: number | null; target: number | null; trail: number | null; gateExit: boolean; maxBars: number };
type Entry = (i: number, long: boolean) => Plan | null;
export type Trade = { at: number; bars: number; gross: number };

export function strategies(bars: Candle[], x: Ind): Record<string, Entry> {
  const feeOk = (dist: number, c: number) => dist >= (3 * c * 2 * 4) / 10_000; // the agent's fee filter at 4 bps taker
  return {
    dip: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || (s * (x.ema[i]! - c)) / a <= 2 || !feeOk(3 * a, c)) return null;
      return { stop: c - s * 3 * a, target: c + s * 3 * a, trail: null, gateExit: false, maxBars: 48 };
    },
    pullback: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || !(s * (bars[i - 1]!.close - x.ema[i - 1]!) < 0 && s * (c - x.ema[i]!) > 0) || !feeOk(3 * a, c)) return null;
      return { stop: c - s * 1.5 * a, target: c + s * 3 * a, trail: null, gateExit: false, maxBars: 48 };
    },
    breakout: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close;
      if (!a || !x.hh[i] || !(long ? c > x.hh[i]! : c < x.ll[i]!)) return null;
      return { stop: long ? c - 3 * a : c + 3 * a, target: null, trail: 3, gateExit: true, maxBars: Infinity };
    },
    regime: () => ({ stop: null, target: null, trail: null, gateExit: true, maxBars: Infinity }),
  };
}

/** Every trade one rule takes for one bias. A bar touching both stop and target counts as the stop. */
export function sim(bars: Candle[], x: Ind, gate: MarketRead[], frame: number, bias: Bias, entry: Entry): Trade[] {
  const long = bias === 'long', s = long ? 1 : -1, out: Trade[] = [];
  for (let i = 60; i < bars.length; i++) {
    if (!withMarket(bias, gate[i]!)) continue;
    const p = entry(i, long);
    if (!p) continue;
    const e = bars[i]!.close;
    let stop = p.stop, best = e, exit = 0, done = false, j = i + 1;
    const hitStop = (px: number) => stop !== null && s * (px - stop) <= 0;
    const hitTgt = (px: number) => p.target !== null && s * (px - p.target) >= 0;
    for (; j < bars.length; j++) {
      const b = bars[j]!;
      if (hitStop(b.open) || hitTgt(b.open)) [exit, done] = [b.open, true]; // gapped through: out at the open
      else if (hitStop(long ? b.low : b.high)) [exit, done] = [stop!, true];
      else if (hitTgt(long ? b.high : b.low)) [exit, done] = [p.target!, true];
      else if ((p.gateExit && !withMarket(bias, gate[j]!)) || j - i >= p.maxBars) [exit, done] = [b.close, true];
      if (done) break;
      if (p.trail !== null) {
        best = long ? Math.max(best, b.close) : Math.min(best, b.close);
        const t = best - s * p.trail * x.atr[j]!;
        stop = stop === null ? t : long ? Math.max(stop, t) : Math.min(stop, t);
      }
    }
    if (!done) break; // still open when the data ends
    out.push({ at: (bars[i]!.time + frame) * 1000, bars: j - i, gross: s * (exit / e - 1) * 1e4 });
    i = j; // one bar of pause after the exit bar
  }
  return out;
}

function stats(xs: Trade[], cost: number, marketBars: number) {
  const net = xs.map((t) => t.gross - cost), n = xs.length;
  const mean = net.reduce((a, b) => a + b, 0) / (n || 1);
  const sd = Math.sqrt(net.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  return {
    trades: n,
    'win %': n ? Math.round((100 * net.filter((v) => v > 0).length) / n) : '-',
    'gross bps': n ? +(mean + cost).toFixed(1) : '-',
    'net bps': n ? +mean.toFixed(1) : '-',
    '±2se': n > 1 ? +((2 * sd) / Math.sqrt(n)).toFixed(1) : '-',
    'net sum %': +(net.reduce((a, b) => a + b, 0) / 100).toFixed(1),
    'in market %': Math.round((100 * xs.reduce((a, t) => a + t.bars, 0)) / Math.max(1, marketBars)),
    'worst bps': n ? Math.round(Math.min(...net)) : '-',
  };
}

const FRAMES = { '15m': 900, '1h': 3600, '4h': 14_400 } as const;
const PLAN: [string, keyof typeof FRAMES][] = [['dip', '15m'], ['dip', '1h'], ['pullback', '15m'], ['pullback', '1h'], ['breakout', '15m'], ['breakout', '1h'], ['breakout', '4h'], ['regime', '1h']];
const TEST_FROM = Date.UTC(2026, 5, 1);

async function main() {
  const { values: a } = parseArgs({ options: { venue: { type: 'string', default: 'pacifica' }, cost: { type: 'string', default: '10' }, from: { type: 'string', default: '2025-09-01' } } });
  const venue = a.venue as Venue, cost = Number(a.cost), from = Date.parse(a.from);
  if (!['pacifica', 'phoenix'].includes(venue)) throw new Error('--venue pacifica|phoenix');
  const trades = new Map<string, Trade[]>();
  const barsIn = new Map<string, [number, number]>(); // frame → bars before and from TEST_FROM, all markets together
  for (const sym of ['SOL', 'BTC', 'ETH']) {
    const m15 = await candles(venue, sym, '15m', from);
    const d1 = await candles(venue, sym, '1d', from - 300 * 86_400_000);
    const h4 = await candles(venue, sym, '4h', from - 300 * 14_400_000);
    for (const [fname, fsec] of Object.entries(FRAMES)) {
      const bars = fsec === 900 ? m15 : agg(m15, fsec);
      const x = indicators(bars), gate = gates(bars, fsec, d1, h4), entries = strategies(bars, x);
      const sel = bars.filter((b) => b.time * 1000 < TEST_FROM).length, [s0, t0] = barsIn.get(fname) ?? [0, 0];
      barsIn.set(fname, [s0 + sel, t0 + bars.length - sel]);
      for (const [name, frame] of PLAN) {
        if (frame !== fname) continue;
        const xs = (['long', 'short'] as const).flatMap((b) => sim(bars, x, gate, fsec, b, entries[name]!));
        trades.set(`${name} ${frame}`, [...(trades.get(`${name} ${frame}`) ?? []), ...xs]);
      }
    }
  }
  console.log(`${venue} 15m candles from ${a.from} (1h and 4h built from them) · cost ${cost} bps a round trip · SELECT before 1 Jun 2026, TEST after`);
  const rows = PLAN.flatMap(([name, frame]) => {
    const xs = trades.get(`${name} ${frame}`)!, [sel, test] = barsIn.get(frame)!;
    return [
      { strategy: `${name} ${frame}`, period: 'SELECT', ...stats(xs.filter((t) => t.at < TEST_FROM), cost, sel) },
      { strategy: `${name} ${frame}`, period: 'TEST', ...stats(xs.filter((t) => t.at >= TEST_FROM), cost, test) },
      { strategy: `${name} ${frame}`, period: 'ALL', ...stats(xs, cost, sel + test) },
    ];
  });
  console.table(rows);
  console.log('net bps: a trade after costs, in bps of its notional. ±2se: a mean inside it is not told apart from zero. Funding is not counted.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

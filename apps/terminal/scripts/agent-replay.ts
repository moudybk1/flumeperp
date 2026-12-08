// npm run replay -- [--frame 15m] [--venue pacifica|phoenix] [--from 2025-09-01] [--fee 4] [--slip 1] [--markets SOL,BTC,ETH]
// Replays Agentic Trade's own rules (server/engine/agent.ts: the D1/H4 gate, the 2-range dip, the fee filter, 3-range
// target and stop, the 48-bar time stop, one bar of pause) on a venue's past candles, both biases, and reports each
// scalp in bps of its notional, split by period. Monday picked these rules on Perpl 15m candles from Jun to Nov 2026,
// so that window is the in-sample one; before it and after 17 Nov 2026 the rules had not seen the market.
// Left out: sessions (loss limit, target, hours), the governor's size (every scalp is one unit here) and funding.
// A bar that touches both stop and target counts as a stop. Costs: --fee (taker) and --slip, both per side, in bps.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MAX_BARS, MIN_TARGET_FEES, marketRead, scalpExits, scalpSignal, trendOf, withMarket, type Bias } from '../server/engine/agent.ts';
import { INTERVALS, type Candle, type Interval } from '../server/venues/feed.ts';

export type Scalp = { bias: Bias; at: number; by: 'target' | 'stop' | 'time'; grossBps: number };

/** Every scalp the agent's rules take on one frame's bars for one bias, with the D1 and H4 bars as the gate. */
export function replay(bars: Candle[], d1: Candle[], h4: Candle[], bias: Bias, frameSec: number, feeBps: number): Scalp[] {
  const out: Scalp[] = [];
  const long = bias === 'long';
  let di = 0, hi = 0, gate = { key: '', ok: false };
  for (let i = 54; i < bars.length; i++) {
    const t = bars[i]!.time + frameSec; // bar i has just closed
    while (di < d1.length && d1[di]!.time + 86_400 <= t) di++;
    while (hi < h4.length && h4[hi]!.time + 14_400 <= t) hi++;
    if (gate.key !== `${di}:${hi}`) {
      // the agent's chart() holds the last 300 closed bars of each frame
      const read = marketRead(trendOf(d1.slice(Math.max(0, di - 300), di)), trendOf(h4.slice(Math.max(0, hi - 300), hi)));
      gate = { key: `${di}:${hi}`, ok: withMarket(bias, read) };
    }
    if (!gate.ok) continue;
    const sig = scalpSignal(bars.slice(Math.max(0, i - 299), i + 1), bias);
    if (!sig) continue;
    const entry = bars[i]!.close;
    const { tp, sl } = scalpExits(bias, entry, sig.atr);
    if (Math.abs(tp - entry) < (MIN_TARGET_FEES * entry * 2 * feeBps) / 10_000) continue;
    const stop = (px: number) => (long ? px <= sl : px >= sl);
    const target = (px: number) => (long ? px >= tp : px <= tp);
    let j = i + 1, exit = 0, by: Scalp['by'] | null = null;
    for (; j < bars.length && !by; j++) {
      const b = bars[j]!;
      if (stop(b.open)) [exit, by] = [b.open, 'stop']; // gapped through: out at the open
      else if (target(b.open)) [exit, by] = [b.open, 'target'];
      else if (stop(long ? b.low : b.high)) [exit, by] = [sl, 'stop'];
      else if (target(long ? b.high : b.low)) [exit, by] = [tp, 'target'];
      else if (b.time + frameSec - t >= MAX_BARS * frameSec) [exit, by] = [b.close, 'time'];
    }
    if (!by) break; // still open when the data ends
    out.push({ bias, at: t * 1000, by, grossBps: (long ? exit / entry - 1 : 1 - exit / entry) * 1e4 });
    // ponytail: the next look is the bar after the exit bar. The live agent, after its one-bar pause, also reads the
    // exit bar's close late (at the price of that moment); modelling that needs ticks, not candles.
    i = j - 1;
  }
  return out;
}

// ── Candles, paged and cached under data/replay for the day ─────────────────
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function json(url: string): Promise<any> {
  for (let n = 0; ; n++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (res.ok) return res.json();
    if (n === 8 || (res.status !== 429 && res.status < 500)) throw new Error(`${new URL(url).host} answered ${res.status}`);
    // Pacifica: `ratelimit: "credits";r=0;t=42`, t the seconds until its 60 s window refills.
    const wait = Number(res.headers.get('ratelimit')?.match(/t=(\d+)/)?.[1] ?? 10) + 1;
    console.log(`  ${new URL(url).host} answered ${res.status}: waiting ${wait} s`);
    await sleep(wait * 1000);
  }
}

/** binance: prices only, from the archive npm run binance-archive writes; Flume trades on the other two. */
export type Venue = 'pacifica' | 'phoenix' | 'binance';
const PAGE = { pacifica: 3990, phoenix: 2490 };
function page(venue: 'pacifica' | 'phoenix', sym: string, iv: Interval, from: number, to: number): Promise<Candle[]> {
  if (venue === 'pacifica') {
    return json(`https://api.pacifica.fi/api/v1/kline?symbol=${sym}&interval=${iv}&start_time=${from}&end_time=${to}`).then((r) =>
      (r.data ?? []).map((k: any) => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v })),
    );
  }
  return json(`https://perp-api.phoenix.trade/v1/candles/${sym}?timeframe=${iv}&startTime=${from}&endTime=${to}&limit=2500`).then((r) =>
    (Array.isArray(r) ? r : []).map((k: any) => ({ time: k.time / 1000, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume })),
  );
}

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

export async function candles(venue: Venue, sym: string, iv: Interval, from: number): Promise<Candle[]> {
  if (venue === 'binance') {
    const five: Candle[] = JSON.parse(readFileSync(`data/replay/binance-${sym}-5m.json`, 'utf8'));
    return agg(five.filter((c) => c.time * 1000 >= from), INTERVALS[iv]);
  }
  const now = Date.now();
  const file = `data/replay/${venue}-${sym}-${iv}-${new Date(from).toISOString().slice(0, 10)}-${new Date(now).toISOString().slice(0, 10)}.json`;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // not fetched today
  }
  const step = PAGE[venue] * INTERVALS[iv] * 1000;
  const byTime = new Map<number, Candle>();
  for (let t = from; t < now; t += step) {
    for (const c of await page(venue, sym, iv, t, Math.min(t + step - 1, now))) byTime.set(c.time, c);
    await sleep(300);
  }
  const out = [...byTime.values()].filter((c) => (c.time + INTERVALS[iv]) * 1000 <= now && c.close > 0).sort((a, b) => a.time - b.time);
  mkdirSync('data/replay', { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  return out;
}

// ── Report ───────────────────────────────────────────────────────────────────
const IN_FROM = Date.UTC(2026, 5, 1), IN_TO = Date.UTC(2026, 10, 17);
const PERIODS: [string, (t: number) => boolean][] = [
  ['before 1 Jun 2026 (unseen)', (t) => t < IN_FROM],
  ['1 Jun - 17 Nov 2026 (in-sample)', (t) => t >= IN_FROM && t < IN_TO],
  ['after 17 Nov 2026 (unseen)', (t) => t >= IN_TO],
  ['all', () => true],
];

function row(period: string, market: string, xs: Scalp[], costBps: number) {
  const net = xs.map((x) => x.grossBps - costBps);
  const mean = net.reduce((a, b) => a + b, 0) / (net.length || 1);
  const sd = Math.sqrt(net.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, net.length - 1));
  const n = (by: Scalp['by']) => xs.filter((x) => x.by === by).length;
  return {
    period,
    market,
    scalps: `${xs.length} (${xs.filter((x) => x.bias === 'long').length}L/${xs.filter((x) => x.bias === 'short').length}S)`,
    'win %': xs.length ? Math.round((100 * net.filter((x) => x > 0).length) / xs.length) : '-',
    'gross bps': xs.length ? +(mean + costBps).toFixed(1) : '-',
    'net bps': xs.length ? +mean.toFixed(1) : '-',
    '±2se': xs.length > 1 ? +((2 * sd) / Math.sqrt(xs.length)).toFixed(1) : '-',
    'net sum %': +(net.reduce((a, b) => a + b, 0) / 100).toFixed(1),
    'target/stop/time': `${n('target')}/${n('stop')}/${n('time')}`,
  };
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      frame: { type: 'string', default: '15m' },
      venue: { type: 'string', default: 'pacifica' },
      from: { type: 'string', default: '2025-09-01' },
      fee: { type: 'string', default: '4' },
      slip: { type: 'string', default: '1' },
      markets: { type: 'string', default: 'SOL,BTC,ETH' },
    },
  });
  const frame = a.frame as Interval;
  const venue = a.venue as Venue;
  if (!['1m', '5m', '15m'].includes(frame) || !['pacifica', 'phoenix', 'binance'].includes(venue)) throw new Error('--frame 1m|5m|15m, --venue pacifica|phoenix|binance');
  const from = Date.parse(a.from);
  const feeBps = Number(a.fee), costBps = 2 * (feeBps + Number(a.slip));
  console.log(`Agentic Trade replay · ${venue} ${frame} candles from ${a.from} · cost ${costBps} bps a round trip (taker ${feeBps} + slippage ${a.slip}, each side)`);

  const rows = [];
  const every: Scalp[] = [];
  for (const sym of a.markets.split(',')) {
    // The gate's charts start earlier: their 20-bar averages need history before the first scalp.
    const [bars, d1, h4] = [await candles(venue, sym, frame, from), await candles(venue, sym, '1d', from - 300 * 86_400_000), await candles(venue, sym, '4h', from - 300 * 14_400_000)];
    if (!bars.length) {
      console.log(`${sym}: no ${frame} candles on ${venue} since ${a.from}`);
      continue;
    }
    console.log(`${sym}: ${bars.length} ${frame} bars, ${new Date(bars[0]!.time * 1000).toISOString().slice(0, 10)} to ${new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10)}`);
    const xs = (['long', 'short'] as const).flatMap((b) => replay(bars, d1, h4, b, INTERVALS[frame], feeBps)).sort((p, q) => p.at - q.at);
    every.push(...xs);
    for (const [name, inP] of PERIODS) rows.push(row(name, sym, xs.filter((x) => inP(x.at)), costBps));
  }
  for (const [name, inP] of PERIODS) rows.push(row(name, 'all', every.filter((x) => inP(x.at)), costBps));
  console.table(rows);
  console.log('net bps: per scalp after costs, in bps of its notional. ±2se: two standard errors; a mean inside it is not told apart from zero.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

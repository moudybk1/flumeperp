// npm run strategies -- [--venue pacifica|phoenix] [--frames 5m,15m,1h,4h] [--strategies dip,bb-revert] [--session all|us] [--cost 10] [--maker 1.5] [--from 2025-09-01]
// Entry and exit rules for Agentic Trade, replayed in the agent's frame: the user's bias, trades only while D1 and H4
// agree with it, one position, one bar of pause after an exit. Candidates and parameters were fixed before any result:
//   dip            the agent's rules today: close 2 ATR past EMA20 against the trade, target and stop 3 ATR, 48 bars
//   pullback       previous close on the wrong side of EMA20, this one back on the trend side: target 3 ATR, stop 1.5 ATR, 48 bars
//   breakout       close beyond the prior 20-bar high (low for a short): stop 3 ATR, then 3 ATR under the best close since
//                  entry, and out at the close once D1 and H4 stop agreeing
//   regime         in while D1 and H4 agree with the bias, out when they stop; no stop
//   breakout-hold  breakout's entry on a short chart, held like the 1h breakout: stop and trail 3 × the 1h ATR, D1/H4 exit
//   pullback-hold  pullback's entry on a short chart, held the same way
//   band-maker     a post-only limit at EMA20 ∓ 2 ATR, placed at each close while D1/H4 agree; filled only when the next
//                  bar trades through it; target EMA20 as a resting limit, stop 2 ATR past the entry, 48 bars (Pacifica only:
//                  Flume rests no orders on Phoenix)
//   rsi2           RSI(2) under 10 (over 90 for a short): out at the first close back over the 5-bar average, stop 3 ATR, 48 bars
// Scalps on 5m and 15m, out within 24 bars (12 for vol-climax), every target cleared by the agent's fee filter:
//   bb-revert      the previous close outside Bollinger(20, 2), this one back inside: target the middle band, stop 1.5 ATR
//   stoch-cross    Stochastic(14, 3, 3) %K crossing %D under 20 (over 80 for a short): target 1.5 ATR, stop 1 ATR
//   ema-cross      EMA9 crossing EMA21 the trend's way: out when it crosses back, stop 1.5 ATR
//   vwap-revert    a close 2 ATR from the day's VWAP (UTC) against the trend: target the VWAP, stop 2 ATR
//   supertrend     Supertrend(ATR 14, 3) turning the trend's way: out when it turns back
//   quick-tp       dip's trigger with a near target and a far stop: target 1 ATR, stop 3 ATR
//   tp-only        dip's trigger, target 1 ATR and no stop: closed at the 48th bar if the target never came
//   vol-climax     volume over 3 times its 20-bar mean on a bar against the trend that closes in its far half (a rejected
//                  push): stop 0.1 ATR past that bar's extreme, target 1.5 ATR, 12 bars
// A second round of scalps, after the first all lost. With about 40 rules tried, one now passes only if it is above zero
// on SELECT and TEST on both venues and its whole-period mean clears its ±2se on at least one:
//   orb            the first 30 minutes after the US stock open (13:30 UTC in US summer time, 14:30 otherwise) set a
//                  range; the first close beyond it the trend's way within 3.5 hours: stop the range's middle, target one
//                  range width, out by 6.5 hours after the open; one a day
//   squeeze        Bollinger(20, 2) inside Keltner(EMA20, 1.5 ATR) for the 6 bars before, then a close beyond the
//                  Bollinger band the trend's way: target 2 ATR, stop 1 ATR, 24 bars
//   momentum-bar   a bar over 2 ATR long the trend's way closing in its last quarter: target 1.5 ATR, stop 1 ATR, 12 bars
//   level-retest   after closing beyond the previous UTC day's high (low for a short), a bar that touches it and closes
//                  back beyond it: stop 1 ATR past the level, target 2 ATR, 24 bars
// Not tested: the Pacifica-Phoenix gap. On 5m closes it is 4 to 7 bps typically, under the 20 bps four taker legs cost, and
// the rare wide gaps come from last trades, not prices one could take; that needs recorded order books.
// Rules are picked on SELECT (before 1 Jun 2026) and judged on TEST (from 1 Jun 2026). Funding is not counted.
// A short-chart rule passes only if its net is above zero on Pacifica's SELECT and TEST and on Phoenix's whole period.
//
// Found on 8 Dec 2026, net bps a trade at 10 bps a round trip, whole period (±2 standard errors):
//   Pacifica: dip 15m -13 (±7), pullback 15m -6 (±4), breakout 15m -2 (±9), breakout 1h +22 (±36), regime 1h +20 (±46)
//   Phoenix:  dip 15m -11 (±8), pullback 15m -8 (±4), breakout 15m +2 (±11), breakout 1h +31 (±43), regime 1h +12 (±50)
// Nothing was positive on SELECT. Breakout 1h and regime 1h lost on SELECT and gained on TEST: kept as the 1h candidate,
// not proven, until a longer history (years, several sideways markets) and funding say more.
// Short charts, whole period, Pacifica / Phoenix: breakout-hold 15m +21 (±23) / +20 (±27) is the only one that passes,
// and it holds for a day or two like the 1h breakout. Every scalp lost: before costs they make 0 to 12 bps against 10 of
// costs. Supertrend 15m -2 / +2, stoch-cross 15m -7 / -7, band-maker 15m -8 (maker fees, filled on the way down),
// quick-tp 15m -12 / -12 with 70% of trades won, tp-only 15m -15 / -19 with 80% won and a worst trade of -9.5%.
// On 5m every scalp loses on both venues, -6 to -12, and breakout-hold 5m (+10.5 / +13.5) lost on Pacifica's SELECT.
// Second round, whole period, Pacifica / Phoenix: none passes. orb 5m +9.2 (±10.5) / 0.0 (±10.7), the only scalp that
// makes about twice its costs before them on Pacifica (+19 bps); over the same months as Phoenix (from 18 Nov 2025) it
// is +5.2 / 0.0, quarter by quarter +9, -10, 0, +15 on Pacifica, and it loses on BTC on both. orb 15m +6.2 / -1.9,
// squeeze 15m +3.5 / 0.0, level-retest -5 to -14, momentum-bar -10 to -14 (a strong bar does not carry on).
// Third round. --session us (enter only in the 6.5 hours after the US stock open), on every scalp at once: none passes.
// It lifts the trend-following scalps on 15m: breakout 15m +6.6 (±17) / +13.8 (±20), squeeze 15m +7.1 / +5.7, supertrend
// 15m +8.8 / +16.4, but each loses on one venue's SELECT or TEST; mean reversion still loses in US hours.
// Not a rule: BTC leading SOL and ETH. After a 1m BTC move over 2 sd that the alt followed by less than half, the alt
// moves on 4 to 7 bps over the next one or two minutes (±1.5 to 4, Pacifica, Oct to Dec 2026), then stops; on 5m the
// effect is noise. Real, and under the 10 bps a taker round trip costs.
//
// Binance check (npm run binance-archive, then --venue binance --from 2020-01-01 --by year). Finalists and the bar were
// fixed before the run: over Jan 2020 to Aug 2025, which no rule was picked on, the mean after costs must clear its ±2se
// and at least 4 of the 6 years must be above zero. Over the same months as Pacifica, Binance prices give the same
// picture (dip 15m -11.7 there, -13.0 on Pacifica). Net bps a trade, Jan 2020 to Aug 2025:
//   orb 5m -4.8 (±5.3), years 2020-25: +0.1 -5.1 -4.4 -2.7 -8.8 -8.4
//   breakout 15m US -2.1 (±13.8): -10.9 +10.2 -15.6 +7.8 -14.8 +11.3
//   squeeze 15m US -3.8 (±8.0): +22.9 +11.7 -3.1 -8.8 -17.4 -28.6 (worked in 2020-21, not since)
//   supertrend 15m US +7.9 (±16.5): -24.9 +22.9 -8.3 -7.7 +28.4 +31.6
//   dip 15m (the agent today) -11.1 (±7.2): below zero every year
//   breakout 1h +2.8 (±24.6): +28.5 +9.5 -19.1 +32.5 -34.1 +12.3
//   regime 1h +39.5 (±33.5): +94.9 +115.5 -0.8 +52.5 -1.5 -16.9, the one mean that clears its ±2se, all of it from
//   the trending years 2020, 2021 and 2023, before funding, which longs paid heavily in 2021
// None passes. The short-chart finalists were luck in a short sample.
// At a 4 bps round trip (maker-like, with no adverse fills: a best case), Jan 2020 to Aug 2025: orb 5m +1.2 (±5.3,
// 4 of 6 years above zero), breakout 15m US +3.9 (±13.8), squeeze 15m US +2.2 (±8.0), supertrend 15m US +13.9 (±16.5,
// 3 of 6 years). Still none passes; maker-replay.ts shows real resting fills cost more than they save.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { marketRead, trendOf, withMarket, type Bias, type MarketRead } from '../server/engine/agent.ts';
import type { Candle, Interval } from '../server/venues/feed.ts';
import { agg, candles, type Venue } from './agent-replay.ts';

/** Per bar: EMA20, the agent's ATR (plain 14-bar mean of true ranges), the prior 20 bars' high and low, RSI(2), SMA5. */
export function indicators(bars: Candle[]) {
  const n = bars.length, ema = new Float64Array(n), atr = new Float64Array(n), hh = new Float64Array(n), ll = new Float64Array(n);
  const rsi2 = new Float64Array(n).fill(50), sma5 = new Float64Array(n);
  let e = bars[0]?.close ?? 0, up = 0, down = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i]!;
    ema[i] = e = e + (2 / 21) * (b.close - e);
    if (i >= 1) {
      const d = b.close - bars[i - 1]!.close;
      up = (up + Math.max(d, 0)) / 2; // Wilder's average over 2 bars
      down = (down + Math.max(-d, 0)) / 2;
      rsi2[i] = up + down ? (100 * up) / (up + down) : 50;
    }
    if (i >= 4) sma5[i] = (bars[i]!.close + bars[i - 1]!.close + bars[i - 2]!.close + bars[i - 3]!.close + bars[i - 4]!.close) / 5;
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
  // The scalps' indicators.
  const sma20 = new Float64Array(n), sd20 = new Float64Array(n), ema9 = new Float64Array(n), ema21 = new Float64Array(n);
  const stochK = new Float64Array(n).fill(50), stochD = new Float64Array(n).fill(50), vwap = new Float64Array(n), vol20 = new Float64Array(n);
  const trend = new Int8Array(n); // Supertrend: 1 up, -1 down
  const raw = new Float64Array(n).fill(50);
  // The previous UTC day's high and low, and the US-open range once its 30 minutes are over (0 before).
  const pdh = new Float64Array(n), pdl = new Float64Array(n), orHigh = new Float64Array(n), orLow = new Float64Array(n), orOpen = new Float64Array(n);
  let dayHigh = 0, dayLow = 0, prevHigh = 0, prevLow = 0, open = 0, rHigh = -Infinity, rLow = Infinity;
  let e9 = bars[0]?.close ?? 0, e21 = e9, day = -1, pv = 0, v = 0, upper = 0, lower = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i]!;
    if (Math.floor(b.time / 86_400) !== day) {
      if (day >= 0) [prevHigh, prevLow] = [dayHigh, dayLow];
      [dayHigh, dayLow, open, rHigh, rLow] = [b.high, b.low, usOpen(Math.floor(b.time / 86_400) * 86_400), -Infinity, Infinity];
    }
    [pdh[i], pdl[i], orOpen[i]] = [prevHigh, prevLow, open];
    if (b.time >= open && b.time < open + 1800) [rHigh, rLow] = [Math.max(rHigh, b.high), Math.min(rLow, b.low)];
    else if (b.time >= open + 1800 && rHigh > rLow) [orHigh[i], orLow[i]] = [rHigh, rLow];
    [dayHigh, dayLow] = [Math.max(dayHigh, b.high), Math.min(dayLow, b.low)];
    ema9[i] = e9 = e9 + (2 / 10) * (b.close - e9);
    ema21[i] = e21 = e21 + (2 / 22) * (b.close - e21);
    if (i >= 19) {
      let m = 0, q = 0;
      for (let k = i - 19; k <= i; k++) m += bars[k]!.close;
      m /= 20;
      for (let k = i - 19; k <= i; k++) q += (bars[k]!.close - m) ** 2;
      sma20[i] = m;
      sd20[i] = Math.sqrt(q / 20);
    }
    if (i >= 13) {
      let h = -Infinity, l = Infinity;
      for (let k = i - 13; k <= i; k++) (h = Math.max(h, bars[k]!.high)), (l = Math.min(l, bars[k]!.low));
      raw[i] = h > l ? (100 * (b.close - l)) / (h - l) : 50;
    }
    if (i >= 15) stochK[i] = (raw[i]! + raw[i - 1]! + raw[i - 2]!) / 3;
    if (i >= 17) stochD[i] = (stochK[i]! + stochK[i - 1]! + stochK[i - 2]!) / 3;
    if (Math.floor(b.time / 86_400) !== day) [day, pv, v] = [Math.floor(b.time / 86_400), 0, 0];
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    v += b.volume;
    vwap[i] = v ? pv / v : b.close;
    if (i >= 20) {
      let s = 0;
      for (let k = i - 20; k < i; k++) s += bars[k]!.volume;
      vol20[i] = s / 20;
    }
    const mid = (b.high + b.low) / 2, a = atr[i]!;
    if (!a) continue;
    const prev = bars[i - 1]!.close, up = mid + 3 * a, lo = mid - 3 * a;
    upper = !upper || up < upper || prev > upper ? up : upper;
    lower = !lower || lo > lower || prev < lower ? lo : lower;
    const was = trend[i - 1] || 1;
    trend[i] = was === -1 && b.close > upper ? 1 : was === 1 && b.close < lower ? -1 : was;
  }
  return { ema, atr, hh, ll, rsi2, sma5, sma20, sd20, ema9, ema21, stochK, stochD, vwap, vol20, trend, pdh, pdl, orHigh, orLow, orOpen };
}

/** The US stock open on the UTC day starting at `dayStart` (seconds): 13:30 UTC in US summer time, 14:30 otherwise. */
export function usOpen(dayStart: number) {
  const y = new Date(dayStart * 1000).getUTCFullYear();
  const sunday = (m: number, nth: number) => {
    const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
    return Date.UTC(y, m, 1 + ((7 - first) % 7) + 7 * (nth - 1)) / 1000;
  };
  return dayStart + (dayStart >= sunday(2, 2) && dayStart < sunday(10, 1) ? 13.5 : 14.5) * 3600;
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

/** The ATR of the last closed 1h bar at each bar's close. */
export function hourAtr(bars: Candle[], frame: number): Float64Array {
  const h = agg(bars, 3600), a = indicators(h).atr, out = new Float64Array(bars.length);
  let k = 0;
  bars.forEach((b, i) => {
    while (k < h.length && h[k]!.time + 3600 <= b.time + frame) k++;
    out[i] = k ? a[k - 1]! : 0;
  });
  return out;
}

type Plan = {
  limit?: number; // a post-only order resting through the next bar at this price; otherwise a market order at this close
  stop: number | null;
  target: number | null;
  makerTarget?: boolean; // the target rests as a limit: filled only through it, at the maker fee
  trail: number | null; // this many trailAtr from the best close since entry
  trailAtr?: Float64Array;
  gateExit: boolean;
  exitIf?: (j: number) => boolean; // out at bar j's close
  maxBars: number;
};
type Entry = (i: number, long: boolean) => Plan | null;
export type Trade = { at: number; bars: number; gross: number; cost: number };
/** Per side, in bps: taker includes slippage. */
export type Costs = { taker: number; maker: number };

export function strategies(bars: Candle[], x: Ind, h1Atr: Float64Array = x.atr): Record<string, Entry> {
  const feeOk = (dist: number, c: number) => dist >= (3 * c * 2 * 4) / 10_000; // the agent's fee filter at 4 bps taker
  const pulledBack = (i: number, s: number) => s * (bars[i - 1]!.close - x.ema[i - 1]!) < 0 && s * (bars[i]!.close - x.ema[i]!) > 0;
  const broke = (i: number, long: boolean) => !!x.hh[i] && (long ? bars[i]!.close > x.hh[i]! : bars[i]!.close < x.ll[i]!);
  const hold = (c: number, s: number, i: number): Plan | null =>
    h1Atr[i] ? { stop: c - s * 3 * h1Atr[i]!, target: null, trail: 3, trailAtr: h1Atr, gateExit: true, maxBars: Infinity } : null;
  const step = bars.length > 1 ? bars[1]!.time - bars[0]!.time : 0; // the frame, in seconds
  const orbDays = new Set<string>();
  return {
    dip: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || (s * (x.ema[i]! - c)) / a <= 2 || !feeOk(3 * a, c)) return null;
      return { stop: c - s * 3 * a, target: c + s * 3 * a, trail: null, gateExit: false, maxBars: 48 };
    },
    pullback: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || !pulledBack(i, s) || !feeOk(3 * a, c)) return null;
      return { stop: c - s * 1.5 * a, target: c + s * 3 * a, trail: null, gateExit: false, maxBars: 48 };
    },
    breakout: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close;
      if (!a || !broke(i, long)) return null;
      return { stop: long ? c - 3 * a : c + 3 * a, target: null, trail: 3, gateExit: true, maxBars: Infinity };
    },
    regime: () => ({ stop: null, target: null, trail: null, gateExit: true, maxBars: Infinity }),
    'breakout-hold': (i, long) => (broke(i, long) ? hold(bars[i]!.close, long ? 1 : -1, i) : null),
    'pullback-hold': (i, long) => (pulledBack(i, long ? 1 : -1) ? hold(bars[i]!.close, long ? 1 : -1, i) : null),
    'band-maker': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1, limit = x.ema[i]! - s * 2 * a;
      if (!a || s * (c - limit) <= 0 || !feeOk(2 * a, c)) return null; // at or past the band, a post-only order would cross
      return { limit, stop: limit - s * 2 * a, target: x.ema[i]!, makerTarget: true, trail: null, gateExit: false, maxBars: 48 };
    },
    rsi2: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || !(long ? x.rsi2[i]! < 10 : x.rsi2[i]! > 90)) return null;
      return { stop: c - s * 3 * a, target: null, trail: null, gateExit: false, exitIf: (j) => s * (bars[j]!.close - x.sma5[j]!) > 0, maxBars: 48 };
    },
    // ── scalps ──
    'bb-revert': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1, band = (k: number) => x.sma20[k]! - s * 2 * x.sd20[k]!;
      if (!a || !x.sd20[i - 1] || !(s * (bars[i - 1]!.close - band(i - 1)) < 0 && s * (c - band(i)) > 0) || !feeOk(s * (x.sma20[i]! - c), c)) return null;
      return { stop: c - s * 1.5 * a, target: x.sma20[i]!, trail: null, gateExit: false, maxBars: 24 };
    },
    'stoch-cross': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1, K = x.stochK, D = x.stochD;
      const crossed = s * (K[i - 1]! - D[i - 1]!) <= 0 && s * (K[i]! - D[i]!) > 0 && (long ? K[i]! < 20 : K[i]! > 80);
      if (!a || i < 20 || !crossed || !feeOk(1.5 * a, c)) return null;
      return { stop: c - s * a, target: c + s * 1.5 * a, trail: null, gateExit: false, maxBars: 24 };
    },
    'ema-cross': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1, gap = (k: number) => s * (x.ema9[k]! - x.ema21[k]!);
      if (!a || !(gap(i - 1) <= 0 && gap(i) > 0)) return null;
      return { stop: c - s * 1.5 * a, target: null, trail: null, gateExit: false, exitIf: (j) => gap(j) < 0, maxBars: 24 };
    },
    'vwap-revert': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || s * (x.vwap[i]! - c) <= 2 * a || !feeOk(s * (x.vwap[i]! - c), c)) return null;
      return { stop: c - s * 2 * a, target: x.vwap[i]!, trail: null, gateExit: false, maxBars: 24 };
    },
    supertrend: (i, long) => {
      const s = long ? 1 : -1;
      if (!x.atr[i - 1] || !(x.trend[i - 1] !== s && x.trend[i] === s)) return null;
      return { stop: null, target: null, trail: null, gateExit: false, exitIf: (j) => x.trend[j] !== s, maxBars: 24 };
    },
    'quick-tp': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || (s * (x.ema[i]! - c)) / a <= 2 || !feeOk(a, c)) return null;
      return { stop: c - s * 3 * a, target: c + s * a, trail: null, gateExit: false, maxBars: 24 };
    },
    'tp-only': (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      if (!a || (s * (x.ema[i]! - c)) / a <= 2 || !feeOk(a, c)) return null;
      return { stop: null, target: c + s * a, trail: null, gateExit: false, maxBars: 48 };
    },
    'vol-climax': (i, long) => {
      const a = x.atr[i]!, b = bars[i]!, s = long ? 1 : -1, range = b.high - b.low;
      const rejected = range > 0 && (long ? (b.close - b.low) / range : (b.high - b.close) / range) > 0.5;
      if (!a || !x.vol20[i] || b.volume <= 3 * x.vol20[i]! || s * (b.close - b.open) >= 0 || !rejected || !feeOk(1.5 * a, b.close)) return null;
      return { stop: (long ? b.low : b.high) - s * 0.1 * a, target: b.close + s * 1.5 * a, trail: null, gateExit: false, maxBars: 12 };
    },
    orb: (i, long) => {
      const b = bars[i]!, hi = x.orHigh[i]!, lo = x.orLow[i]!, open = x.orOpen[i]!, key = `${open}:${long}`, w = hi - lo;
      if (!hi || orbDays.has(key) || b.time + step > open + 3.5 * 3600 || !(long ? b.close > hi : b.close < lo)) return null;
      orbDays.add(key); // the first break of the day only, taken or not
      if (!feeOk(w, b.close)) return null;
      return { stop: (hi + lo) / 2, target: b.close + (long ? w : -w), trail: null, gateExit: false, exitIf: (j) => bars[j]!.time + step >= open + 6.5 * 3600, maxBars: Infinity };
    },
    squeeze: (i, long) => {
      const a = x.atr[i]!, c = bars[i]!.close, s = long ? 1 : -1;
      const tight = (k: number) => !!x.sd20[k] && x.sma20[k]! + 2 * x.sd20[k]! < x.ema[k]! + 1.5 * x.atr[k]! && x.sma20[k]! - 2 * x.sd20[k]! > x.ema[k]! - 1.5 * x.atr[k]!;
      if (!a || i < 26 || ![1, 2, 3, 4, 5, 6].every((d) => tight(i - d)) || s * (c - (x.sma20[i]! + s * 2 * x.sd20[i]!)) <= 0 || !feeOk(2 * a, c)) return null;
      return { stop: c - s * a, target: c + s * 2 * a, trail: null, gateExit: false, maxBars: 24 };
    },
    'momentum-bar': (i, long) => {
      const a = x.atr[i]!, b = bars[i]!, s = long ? 1 : -1, range = b.high - b.low;
      const strong = range >= 2 * x.atr[i - 1]! && s * (b.close - b.open) > 0 && (long ? (b.close - b.low) / range : (b.high - b.close) / range) >= 0.75;
      if (!a || !x.atr[i - 1] || !strong || !feeOk(1.5 * a, b.close)) return null;
      return { stop: b.close - s * a, target: b.close + s * 1.5 * a, trail: null, gateExit: false, maxBars: 12 };
    },
    'level-retest': (i, long) => {
      const a = x.atr[i]!, b = bars[i]!, s = long ? 1 : -1, level = long ? x.pdh[i]! : x.pdl[i]!;
      if (!a || !level || !(s * (bars[i - 1]!.close - level) > 0 && s * ((long ? b.low : b.high) - level) <= 0 && s * (b.close - level) > 0) || !feeOk(2 * a, b.close)) return null;
      return { stop: level - s * a, target: b.close + s * 2 * a, trail: null, gateExit: false, maxBars: 24 };
    },
  };
}

/** Every trade one rule takes for one bias. A bar touching both stop and target counts as the stop. */
export function sim(bars: Candle[], x: Ind, gate: MarketRead[], frame: number, bias: Bias, entry: Entry, costs: Costs = { taker: 5, maker: 1.5 }): Trade[] {
  const long = bias === 'long', s = long ? 1 : -1, out: Trade[] = [];
  for (let i = 60; i < bars.length - 1; i++) {
    if (!withMarket(bias, gate[i]!)) continue;
    const p = entry(i, long);
    if (!p) continue;
    const maker = p.limit !== undefined;
    if (maker && s * (p.limit! - (long ? bars[i + 1]!.low : bars[i + 1]!.high)) <= 0) continue; // not filled: placed again at the next close
    const e = maker ? p.limit! : bars[i]!.close, from = maker ? i + 1 : i, ta = p.trailAtr ?? x.atr;
    let stop = p.stop, best = e, exit = 0, done = false, atTarget = false, j = i + 1;
    const hitStop = (px: number) => stop !== null && s * (px - stop) <= 0;
    const hitTgt = (px: number) => p.target !== null && (p.makerTarget ? s * (px - p.target) > 0 : s * (px - p.target) >= 0);
    for (; j < bars.length; j++) {
      const b = bars[j]!, fillBar = maker && j === i + 1; // on the fill bar only its far side counts: the order filled on the way there
      if (!fillBar && hitStop(b.open)) [exit, done] = [b.open, true]; // gapped through: out at the open
      else if (!fillBar && hitTgt(b.open)) [exit, done, atTarget] = [p.makerTarget ? p.target! : b.open, true, true];
      else if (hitStop(long ? b.low : b.high)) [exit, done] = [stop!, true];
      else if (!fillBar && hitTgt(long ? b.high : b.low)) [exit, done, atTarget] = [p.target!, true, true];
      else if ((p.gateExit && !withMarket(bias, gate[j]!)) || p.exitIf?.(j) || j - from >= p.maxBars) [exit, done] = [b.close, true];
      if (done) break;
      if (p.trail !== null) {
        best = long ? Math.max(best, b.close) : Math.min(best, b.close);
        const t = best - s * p.trail * ta[j]!;
        stop = stop === null ? t : long ? Math.max(stop, t) : Math.min(stop, t);
      }
    }
    if (!done) break; // still open when the data ends
    const cost = (maker ? costs.maker : costs.taker) + (atTarget && p.makerTarget ? costs.maker : costs.taker);
    out.push({ at: (bars[from]!.time + frame) * 1000, bars: j - from, gross: s * (exit / e - 1) * 1e4, cost });
    i = j; // one bar of pause after the exit bar
  }
  return out;
}

function stats(xs: Trade[], marketBars: number) {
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
    'in market %': Math.round((100 * xs.reduce((a, t) => a + t.bars, 0)) / Math.max(1, marketBars)),
    'worst bps': n ? Math.round(Math.min(...net)) : '-',
  };
}

const FRAMES = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400 } as const;
type Frame = keyof typeof FRAMES;
const SHORT = ['dip', 'pullback', 'breakout', 'breakout-hold', 'pullback-hold', 'band-maker', 'rsi2', 'bb-revert', 'stoch-cross', 'ema-cross', 'vwap-revert', 'supertrend', 'quick-tp', 'tp-only', 'vol-climax', 'orb', 'squeeze', 'momentum-bar', 'level-retest'];
const PLAN: [string, Frame][] = [
  ...SHORT.map((n): [string, Frame] => [n, '5m']),
  ...SHORT.map((n): [string, Frame] => [n, '15m']),
  ['dip', '1h'], ['pullback', '1h'], ['breakout', '1h'], ['breakout', '4h'], ['regime', '1h'],
];
const TEST_FROM = Date.UTC(2026, 5, 1);

async function main() {
  const { values: a } = parseArgs({
    options: {
      venue: { type: 'string', default: 'pacifica' },
      frames: { type: 'string', default: '5m,15m,1h,4h' },
      cost: { type: 'string', default: '10' },
      maker: { type: 'string', default: '1.5' },
      from: { type: 'string', default: '2025-09-01' },
      strategies: { type: 'string', default: '' }, // a comma list of names; empty: every one
      session: { type: 'string', default: 'all' }, // us: enter only while the US stock market is open
      by: { type: 'string', default: 'halves' }, // halves: SELECT and TEST; year: each calendar year
    },
  });
  const venue = a.venue as Venue, from = Date.parse(a.from), frames = a.frames.split(',') as Frame[];
  const costs: Costs = { taker: Number(a.cost) / 2, maker: Number(a.maker) };
  if (!['pacifica', 'phoenix', 'binance'].includes(venue) || frames.some((f) => !(f in FRAMES))) throw new Error('--venue pacifica|phoenix|binance, --frames from 5m,15m,1h,4h');
  const periodOf = (ms: number) => (a.by === 'year' ? String(new Date(ms).getUTCFullYear()) : ms < TEST_FROM ? 'SELECT' : 'TEST');
  // Flume rests limit orders on Pacifica only.
  const only = a.strategies ? a.strategies.split(',') : null;
  const plan = PLAN.filter(([n, f]) => frames.includes(f) && (!only || only.includes(n)) && !(n === 'band-maker' && venue !== 'pacifica'));
  const trades = new Map<string, Trade[]>();
  const barsIn = new Map<string, number>(); // `${frame} ${period}` → bars, all markets together
  for (const sym of ['SOL', 'BTC', 'ETH']) {
    const d1 = await candles(venue, sym, '1d', from - 300 * 86_400_000);
    const h4 = await candles(venue, sym, '4h', from - 300 * 14_400_000);
    const m15 = await candles(venue, sym, '15m', from);
    for (const f of frames) {
      const fsec = FRAMES[f];
      const bars = f === '5m' ? await candles(venue, sym, '5m' as Interval, from) : f === '15m' ? m15 : agg(m15, fsec);
      const x = indicators(bars), gate = gates(bars, fsec, d1, h4);
      const all = strategies(bars, x, fsec < 3600 ? hourAtr(bars, fsec) : x.atr);
      const open = (i: number) => bars[i]!.time + fsec >= x.orOpen[i]! && bars[i]!.time + fsec <= x.orOpen[i]! + 6.5 * 3600;
      const entries = a.session === 'us' ? Object.fromEntries(Object.entries(all).map(([k, e]) => [k, (i: number, long: boolean) => (open(i) ? e(i, long) : null)])) : all;
      for (const b of bars) for (const k of [`${f} ${periodOf(b.time * 1000)}`, `${f} ALL`]) barsIn.set(k, (barsIn.get(k) ?? 0) + 1);
      for (const [name, frame] of plan) {
        if (frame !== f) continue;
        const xs = (['long', 'short'] as const).flatMap((b) => sim(bars, x, gate, fsec, b, entries[name]!, costs));
        trades.set(`${name} ${frame}`, [...(trades.get(`${name} ${frame}`) ?? []), ...xs]);
      }
    }
  }
  console.log(`${venue} from ${a.from} (1h and 4h built from 15m) · taker ${costs.taker} bps a side with slippage, maker ${costs.maker} · ${a.by === 'year' ? 'by year' : 'SELECT before 1 Jun 2026, TEST after'}${a.session === 'us' ? ' · US hours only' : ''}`);
  const rows = plan.flatMap(([name, frame]) => {
    const xs = trades.get(`${name} ${frame}`) ?? [];
    const periods = [...new Set(xs.map((t) => periodOf(t.at)))].sort();
    return [...periods, 'ALL'].map((p) => ({ strategy: `${name} ${frame}`, period: p, ...stats(p === 'ALL' ? xs : xs.filter((t) => periodOf(t.at) === p), barsIn.get(`${frame} ${p}`) ?? 0) }));
  });
  console.table(rows);
  console.log('net bps: a trade after costs, in bps of its notional. ±2se: a mean inside it is not told apart from zero. Funding is not counted.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

// Phoenix market feed. Docs: https://docs.phoenix.trade/api/websocket.md
// l2Book: full-depth snapshot each message, bids/asks as [price, size] (USD, base units).
// marketStatsV2: markPrice and currentFundingRate per symbol. No app-level ping; liveness is data flow.
import type { Level } from '../engine/router.ts';
import { getJson, INTERVALS, keepSocket, SILENT_MS, type Book, type Candle, type MarketFeed, type Ticker, type Trade } from './feed.ts';

const REST = 'https://perp-api.phoenix.trade/v1';
const WS = 'wss://perp-api.phoenix.trade/v1/ws';

const levels = (raw: [number, number][] = []): Level[] => raw.map(([price, size]) => ({ price, size }));

type Rules = { takerBps: number; makerBps: number; fundingIntervalHours: number; lot: number };

export function phoenixFeed(syms: string[]): MarketFeed {
  const books = new Map<string, Book>();
  const tickers = new Map<string, Ticker>();
  const rules = new Map<string, Rules>();
  const forming = new Map<string, Candle>(); // `${sym}:${interval}` → the candle still open, from the candles stream
  let sock: { lastMessageAt(): number } | undefined;

  // Fees and funding interval come from Phoenix's market list. takerFee/makerFee are fractions
  // (0.00035 = 3.5 bps, matching docs.phoenix.trade fees page) although the OpenAPI spec says "percent".
  async function loadRules() {
    try {
      const res = await fetch(`${REST}/view/exchange/markets`, { signal: AbortSignal.timeout(10_000) });
      const markets = (await res.json()) as { symbol: string; takerFee: number; makerFee: number; fundingIntervalSeconds: number; baseLotsDecimals: number }[];
      for (const m of markets) {
        if (syms.includes(m.symbol)) {
          rules.set(m.symbol, { takerBps: m.takerFee * 10_000, makerBps: m.makerFee * 10_000, fundingIntervalHours: m.fundingIntervalSeconds / 3600, lot: 10 ** -m.baseLotsDecimals });
        }
      }
    } catch (e) {
      console.error(`phoenix: market list failed (${(e as Error).message}); retrying in 10 s`);
      setTimeout(loadRules, 10_000);
    }
  }

  return {
    venue: 'phoenix',
    start() {
      void loadRules();
      setInterval(loadRules, 60 * 60_000).unref(); // fees rarely change
      sock = keepSocket(
        WS,
        (ws) => {
          for (const coin of syms) ws.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'l2Book', coin } }));
          ws.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'marketStatsV2', symbols: syms } }));
          // REST /candles serves closed candles only; the stream carries the one still forming.
          for (const symbol of syms) {
            for (const timeframe of Object.keys(INTERVALS)) ws.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'candles', symbol, timeframe } }));
          }
        },
        (m) => {
          const at = Date.now();
          if (m.channel === 'candle' && m.candle) {
            const k = m.candle; // time in seconds here (REST uses ms)
            forming.set(`${m.symbol}:${m.timeframe}`, { time: k.time, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume });
          } else if (m.channel === 'l2Book' && syms.includes(m.coin)) {
            books.set(m.coin, { bids: levels(m.bids), asks: levels(m.asks), at });
          } else if (m.channel === 'marketStatsV2' && Array.isArray(m.stats)) {
            for (const s of m.stats) {
              if (!syms.includes(s.symbol)) continue;
              // currentFundingRate is the interval rate in PERCENT (checked 7 Dec 2026: annualizedFundingRate =
              // currentFundingRate × 8760, and /v1/funding/{sym}/rates labels it fundingRatePercentage).
              const hours = rules.get(s.symbol)?.fundingIntervalHours ?? 1;
              tickers.set(s.symbol, {
                mark: s.markPrice,
                oracle: s.oraclePrice,
                prevDay: s.prevDayMarkPrice,
                volume24hUsd: s.dayVolumeUsd,
                openInterest: s.openInterest, // base units
                fundingHourly: s.currentFundingRate / 100 / hours,
                at,
              });
            }
          }
        },
      );
    },
    live: () => !!sock && Date.now() - sock.lastMessageAt() < SILENT_MS,
    book: (s) => books.get(s),
    ticker: (s) => tickers.get(s),
    fees: (s) => rules.get(s),
    lot: (s) => rules.get(s)?.lot,

    // GET /candles/{symbol}: time in ms, numeric OHLCV.
    async candles(sym, interval) {
      const r = await getJson(`${REST}/candles/${sym}?timeframe=${interval}&limit=300`);
      const closed: Candle[] = (Array.isArray(r) ? r : [])
        .map((k: any) => ({ time: k.time / 1000, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume }))
        .sort((a: Candle, b: Candle) => a.time - b.time);
      const open = forming.get(`${sym}:${interval}`);
      return open && open.time > (closed[closed.length - 1]?.time ?? 0) ? [...closed, open] : closed;
    },

    // GET /trades/{symbol}/fills: baseQty is signed by the taker (positive = bought base).
    async trades(sym) {
      const r = await getJson(`${REST}/trades/${sym}/fills?limit=50`);
      return (r.data ?? []).map((t: any): Trade => ({
        venue: 'phoenix',
        price: +t.price,
        size: Math.abs(+t.baseQty),
        side: +t.baseQty > 0 ? 'buy' : 'sell',
        ts: Date.parse(t.timestamp),
      }));
    },
  };
}

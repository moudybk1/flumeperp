// Pacifica market feed. Docs: https://docs.pacifica.fi/api-documentation/api/websocket.md
// book: full top-10 snapshot every 250 ms, data.l = [bids, asks], levels { p, a, n } as strings.
// prices: every symbol about every 3 s; funding is a fraction per hour, settled hourly, + = longs pay.
import type { Level } from '../engine/router.ts';
import { getJson, INTERVALS, keepSocket, SILENT_MS, type Book, type MarketFeed, type Ticker, type Trade } from './feed.ts';

const WS = { mainnet: 'wss://ws.pacifica.fi/ws', testnet: 'wss://test-ws.pacifica.fi/ws' };
const REST = { mainnet: 'https://api.pacifica.fi/api/v1', testnet: 'https://test-api.pacifica.fi/api/v1' };

const levels = (raw: { p: string; a: string }[] = []): Level[] => raw.map((l) => ({ price: Number(l.p), size: Number(l.a) }));

export function pacificaFeed(syms: string[], fees: { takerBps: number; makerBps: number }, network: 'mainnet' | 'testnet'): MarketFeed {
  const books = new Map<string, Book>();
  const tickers = new Map<string, Ticker>();
  const lots = new Map<string, number>();
  const ticks = new Map<string, number>();
  let sock: { lastMessageAt(): number } | undefined;

  async function loadLots() {
    try {
      const r = await getJson(`${REST[network]}/info`);
      for (const m of r.data ?? []) {
        if (!syms.includes(m.symbol)) continue;
        lots.set(m.symbol, Number(m.lot_size));
        ticks.set(m.symbol, Number(m.tick_size));
      }
    } catch (e) {
      console.error(`pacifica: market list failed (${(e as Error).message}); retrying in 10 s`);
      setTimeout(loadLots, 10_000);
    }
  }

  return {
    venue: 'pacifica',
    start() {
      void loadLots();
      sock = keepSocket(
        WS[network],
        (ws) => {
          ws.send(JSON.stringify({ method: 'subscribe', params: { source: 'prices' } }));
          for (const s of syms) ws.send(JSON.stringify({ method: 'subscribe', params: { source: 'book', symbol: s, agg_level: 1 } }));
        },
        (m) => {
          const at = Date.now();
          if (m.channel === 'book' && syms.includes(m.data?.s)) {
            books.set(m.data.s, { bids: levels(m.data.l?.[0]), asks: levels(m.data.l?.[1]), at });
          } else if (m.channel === 'prices' && Array.isArray(m.data)) {
            for (const p of m.data) {
              // next_funding is the estimate for the hour now running; funding is the last settled hour
              if (!syms.includes(p.symbol)) continue;
              tickers.set(p.symbol, {
                mark: Number(p.mark),
                oracle: Number(p.oracle),
                prevDay: Number(p.yesterday_price),
                volume24hUsd: Number(p.volume_24h),
                openInterest: Number(p.open_interest), // base units live, although the REST docs say USD
                fundingHourly: Number(p.next_funding),
                at,
              });
            }
          }
        },
        { everyMs: 30_000, body: JSON.stringify({ method: 'ping' }) }, // Pacifica closes sockets idle for 60 s
      );
    },
    live: () => !!sock && Date.now() - sock.lastMessageAt() < SILENT_MS,
    book: (s) => books.get(s),
    ticker: (s) => tickers.get(s),
    lot: (s) => lots.get(s),
    tick: (s) => ticks.get(s),
    fees: () => fees, // configured base-tier rate until account rates are read (later slice)

    // GET /kline: { t, o, h, l, c, v } with prices as strings; at most 4000 candles per call.
    async candles(sym, interval) {
      const start = Date.now() - 300 * INTERVALS[interval] * 1000;
      const r = await getJson(`${REST[network]}/kline?symbol=${sym}&interval=${interval}&start_time=${start}`);
      return (r.data ?? []).map((k: any) => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v }));
    },

    // GET /trades: both sides of each fill; keep the taker. open_long / close_short are buys.
    async trades(sym) {
      const r = await getJson(`${REST[network]}/trades?symbol=${sym}`);
      return (r.data ?? [])
        .filter((t: any) => t.event_type === 'fulfill_taker')
        .map((t: any): Trade => ({
          venue: 'pacifica',
          price: +t.price,
          size: +t.amount,
          side: t.side === 'open_long' || t.side === 'close_short' ? 'buy' : 'sell',
          ts: t.created_at,
        }));
    },
  };
}

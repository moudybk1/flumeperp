// What every venue feed exposes, plus one WebSocket that reconnects when it goes silent.
import type { Level, Venue } from '../engine/router.ts';

export type Book = { bids: Level[]; asks: Level[]; at: number }; // at = local receive time, ms
// funding: fraction per hour, + = longs pay; openInterest in base units; volume in USD over 24 h
export type Ticker = {
  mark: number | null;
  oracle: number | null;
  prevDay: number | null;
  volume24hUsd: number | null;
  openInterest: number | null;
  fundingHourly: number | null;
  at: number;
};
export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number }; // time: UTC seconds
export type Trade = { venue: Venue; price: number; size: number; side: 'buy' | 'sell'; ts: number }; // taker side
export const INTERVALS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400, '1d': 86_400 } as const;
export type Interval = keyof typeof INTERVALS;

export interface MarketFeed {
  venue: Venue;
  start(): void;
  live(): boolean; // a message within the last 15 s
  book(sym: string): Book | undefined;
  ticker(sym: string): Ticker | undefined;
  fees(sym: string): { takerBps: number; makerBps: number } | undefined;
  lot(sym: string): number | undefined; // the smallest size step, in base units
  tick?(sym: string): number | undefined; // the price step, where Flume rests limit orders (Pacifica)
  candles(sym: string, interval: Interval): Promise<Candle[]>; // REST, oldest first
  trades(sym: string): Promise<Trade[]>; // REST, newest first
}

/** GET a venue REST URL as JSON, with a timeout; throws on a non-2xx answer. */
export async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

export const SILENT_MS = 15_000; // feed not live: reconnect (Blueprint, UF-20)

/** Keep one socket open: reopen 2 s after any close, and close it when nothing arrived for SILENT_MS. */
export function keepSocket(
  url: string,
  onOpen: (ws: WebSocket) => void,
  onMessage: (msg: any) => void,
  ping?: { everyMs: number; body: string },
) {
  let ws: WebSocket;
  let last = 0;
  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => {
      last = Date.now();
      onOpen(ws);
    };
    ws.onmessage = (e) => {
      last = Date.now();
      try {
        onMessage(JSON.parse(String(e.data)));
      } catch {
        // ignore one unreadable frame; silence still triggers a reconnect
      }
    };
    ws.onclose = () => setTimeout(open, 2_000);
  };
  open();
  setInterval(() => {
    if (Date.now() - last > SILENT_MS && ws.readyState !== WebSocket.CLOSED) ws.close();
  }, 5_000).unref();
  if (ping) setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(ping.body), ping.everyMs).unref();
  return { lastMessageAt: () => last };
}

// npm run binance-archive -- [--from 2020-01] [--to 2026-11] [--interval 5m|1m]
// Binance USDT-M perpetual candles (5m by default) for BTC, ETH and SOL from data.binance.vision's monthly archives, each checked
// against its published SHA-256, written to data/replay/binance-<SYM>-<interval>.json. The replays read them with --venue binance:
// years of the same markets that no rule was picked on. Flume does not trade there; only the prices are used.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import type { Candle } from '../server/venues/feed.ts';

const BASE = 'https://data.binance.vision/data/futures/um/monthly/klines';
const { values: a } = parseArgs({ options: { from: { type: 'string', default: '2020-01' }, to: { type: 'string', default: '2026-11' }, interval: { type: 'string', default: '5m' } } });
if (!['1m', '5m'].includes(a.interval)) throw new Error('--interval 1m|5m');

/** The one CSV inside an archive: its deflated data starts after the local file header. */
function unzipOne(zip: Buffer): string {
  if (zip.readUInt32LE(0) !== 0x04034b50 || zip.readUInt16LE(8) !== 8) throw new Error('not a deflated zip entry');
  return inflateRawSync(zip.subarray(30 + zip.readUInt16LE(26) + zip.readUInt16LE(28))).toString();
}

const months: string[] = [];
for (let d = new Date(`${a.from}-01T00:00:00Z`); d.toISOString().slice(0, 7) <= a.to; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));

mkdirSync('data/replay', { recursive: true });
for (const sym of ['BTC', 'ETH', 'SOL']) {
  const out: Candle[] = [];
  for (const ym of months) {
    const url = `${BASE}/${sym}USDT/${a.interval}/${sym}USDT-${a.interval}-${ym}.zip`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) continue; // not listed yet
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    const zip = Buffer.from(await res.arrayBuffer());
    const sum = (await (await fetch(`${url}.CHECKSUM`, { signal: AbortSignal.timeout(30_000) })).text()).trim().split(/\s+/)[0];
    if (createHash('sha256').update(zip).digest('hex') !== sum) throw new Error(`${url}: checksum does not match`);
    for (const line of unzipOne(zip).split('\n')) {
      const p = line.split(',');
      const t = Number(p[0]); // open time in ms (µs in some newer archives); the header row is not a number
      if (!Number.isFinite(t) || p.length < 6) continue;
      out.push({ time: Math.floor((t > 1e14 ? t / 1000 : t) / 1000), open: +p[1]!, high: +p[2]!, low: +p[3]!, close: +p[4]!, volume: +p[5]! });
    }
  }
  out.sort((x, y) => x.time - y.time);
  writeFileSync(`data/replay/binance-${sym}-${a.interval}.json`, JSON.stringify(out));
  console.log(`${sym}: ${out.length} ${a.interval} bars, ${out[0] ? new Date(out[0].time * 1000).toISOString().slice(0, 10) : '-'} to ${out.at(-1) ? new Date(out.at(-1)!.time * 1000).toISOString().slice(0, 10) : '-'}`);
}

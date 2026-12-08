// Pacifica gives an IP 100 credits a minute; fills (~10 a read) and klines (~12) must not be polled blindly.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { keypairFromSeed } from '../server/crypto.ts';
import { chart } from '../server/engine/agent.ts';
import type { Candle, MarketFeed } from '../server/venues/feed.ts';
import { pacificaLive, probeAgent } from '../server/venues/pacifica-live.ts';

test('closed candles are read once per bar, not every few seconds', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 9, 1, 0, 10) }); // 10 s into a 5m bar
  try {
    let reads = 0;
    const feed = { candles: async (): Promise<Candle[]> => (reads++, []) } as unknown as MarketFeed;
    await chart([feed], 'TEST', '5m', 5_000);
    mock.timers.tick(60_000); // past the TTL, same bar
    await chart([feed], 'TEST', '5m', 5_000);
    assert.equal(reads, 1);
    mock.timers.tick(4 * 60_000); // the bar closed
    await chart([feed], 'TEST', '5m', 5_000);
    assert.equal(reads, 2);
  } finally {
    mock.timers.reset();
  }
});

test('fills are read when the account moves; an unbound agent is refused', async (t) => {
  const calls: string[] = [];
  let size = '0';
  let fill = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    calls.push(path);
    if (init?.method === 'POST') return Response.json({ success: false, error: 'X is unauthorized to sign on behalf of Y' }, { status: 400 });
    const data =
      path === '/account' ? { account_equity: '100' }
      : path === '/positions' ? (size === '0' ? [] : [{ symbol: 'SOL', amount: size, side: 'bid', entry_price: '1' }])
      : path === '/trades/history' && fill ? [{ history_id: 1, symbol: 'SOL', side: 'open_long', amount: '0.7', price: '1', fee: '0', event_type: 'fulfill_taker', created_at: 1 }]
      : [];
    return Response.json({ success: true, data });
  });
  const o = { network: 'mainnet' as const, wallet: 'W', agent: keypairFromSeed(new Uint8Array(32)), builderCode: null };
  await assert.rejects(probeAgent(o), { code: 'revoked' });

  const c = pacificaLive({ ...o, fillsSince: 0 });
  const fillReads = () => calls.filter((p) => p === '/trades/history').length;
  const settle = () => new Promise((r) => setImmediate(r));
  await c.refresh();
  await settle();
  await c.refresh();
  await settle();
  assert.equal(fillReads(), 1); // the first look, then nothing moved
  size = '0.5'; // a fill moved the position, and the history does not list it yet
  for (let i = 0; i < 6; i++) {
    await c.refresh();
    await settle();
  }
  assert.equal(fillReads(), 1 + 4, 'read again at four refreshes, then left to the backstop');
  fill = true; // listed now
  size = '0.7';
  await c.refresh();
  await settle();
  await c.refresh();
  await settle();
  assert.equal(fillReads(), 1 + 4 + 1, 'a read that finds the fill ends the search');
});

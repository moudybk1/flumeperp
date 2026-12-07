// npm run smoke: read-only checks before any order (MVP F-18). Every line says ok, or names what failed.
// Optional SMOKE_WALLET=<address> also checks that wallet's Pacifica and Phoenix accounts.
import { config } from '../server/config.ts';
import { pacificaFeed } from '../server/venues/pacifica.ts';
import { phoenixFeed } from '../server/venues/phoenix.ts';
import { routableBooks, sizeForUsd } from '../server/engine/markets.ts';
import { route } from '../server/engine/router.ts';
import { getJson } from '../server/venues/feed.ts';

let failed = 0;
async function check(name: string, fn: () => Promise<string>) {
  try {
    console.log(`ok    ${name}: ${await fn()}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${(e as Error).message}`);
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log(`Flume smoke check · mode ${config.mode} · markets ${config.markets.join(', ')}`);
const feeds = [pacificaFeed(config.markets, config.pacificaFees, config.pacificaNetwork), phoenixFeed(config.markets)];
for (const f of feeds) f.start();

await check('database', async () => {
  const { db } = await import('../server/db.ts');
  const n = (db.prepare('select count(*) n from users').get() as { n: number }).n;
  return `${config.dataDir}/flume-${config.mode}.sqlite, ${n} user(s)`;
});
await check('Pacifica REST', async () => {
  const r = await getJson(`${config.pacificaNetwork === 'testnet' ? 'https://test-api.pacifica.fi' : 'https://api.pacifica.fi'}/api/v1/info`);
  const listed = config.markets.filter((m) => (r.data ?? []).some((x: { symbol: string }) => x.symbol === m));
  if (listed.length !== config.markets.length) throw new Error(`lists only ${listed.join(', ')}`);
  return 'every market listed';
});
await check('Phoenix REST', async () => {
  const r = await getJson('https://perp-api.phoenix.trade/v1/view/exchange/markets');
  const listed = config.markets.filter((m) => r.some((x: { symbol: string }) => x.symbol === m));
  if (listed.length !== config.markets.length) throw new Error(`lists only ${listed.join(', ')}`);
  return 'every market listed';
});

// Give both sockets time to deliver books, funding and (Phoenix) fees.
for (let i = 0; i < 20 && !feeds.every((f) => config.markets.every((m) => f.book(m) && f.fees(m))); i++) await wait(500);
for (const f of feeds) {
  await check(`${f.venue} feed`, async () => {
    const missing = config.markets.filter((m) => !f.book(m));
    if (missing.length) throw new Error(`no book for ${missing.join(', ')} after 10 s`);
    return `live, books for ${config.markets.join(', ')}, taker ${config.markets.map((m) => f.fees(m)?.takerBps ?? '?').join('/')} bps`;
  });
}
await check('routing', async () =>
  config.markets
    .map((m) => {
      const size = sizeForUsd(feeds, m, 100);
      if (!size) throw new Error(`no reference price for ${m}`);
      const r = route(m, 'buy', size, routableBooks(feeds, m, () => true), 50);
      if (!r.chosen) throw new Error(`no venue fills a 100 USD ${m} buy`);
      return `${m}→${r.chosen} (${r.savedBps?.toFixed(2)} bps)`;
    })
    .join(', '),
);
await check('Phoenix SDK', async () => {
  const { phoenixClient } = await import('../server/venues/phoenix-live.ts');
  const c = await phoenixClient();
  return `loaded, program ${String(c.pda.getProgramAddress()).slice(0, 8)}…`;
});
await check('Solana RPC', async () => {
  const res = await fetch(config.rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getVersion' }), signal: AbortSignal.timeout(8_000) });
  const j = (await res.json()) as { result?: { 'solana-core': string } };
  if (!j.result) throw new Error(`${new URL(config.rpcUrl).host} answered without a version`);
  return `${new URL(config.rpcUrl).host}, solana-core ${j.result['solana-core']}`;
});

const wallet = process.env.SMOKE_WALLET;
if (wallet) {
  await check('Pacifica account', async () => {
    const r = await getJson(`https://api.pacifica.fi/api/v1/account?account=${wallet}`).catch(() => null);
    if (!r?.data) throw new Error(`no Pacifica account for ${wallet}`);
    return `equity ${Number(r.data.account_equity).toFixed(2)} USD`;
  });
  await check('Phoenix account', async () => {
    const { hasAccount, positionAuthority } = await import('../server/venues/phoenix-live.ts');
    if (!(await hasAccount(wallet))) throw new Error(`no Phoenix trader account for ${wallet}`);
    const pa = await positionAuthority(wallet).catch(() => null);
    return `trader account found; position authority ${pa === wallet ? 'the wallet itself (not delegated)' : pa ?? 'unread'}`;
  });
}

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks ok.');
process.exit(failed ? 1 : 0);

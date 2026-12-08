// The Pacifica agent Flume makes: the signed-in wallet binds it with its own signature, then Flume probes and seals it.
// Its own database in a temp folder, set before the server modules load.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.FLUME_MODE = 'paper';
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'flume-test-'));
const { b58decode, b58encode, keypairFromSeed, verifyEd25519 } = await import('../server/crypto.ts');
const { get, userByWallet } = await import('../server/db.ts');
const { live } = await import('../server/venues/live.ts');

test('Create agent key: bound with the wallet signature over the exact message, then stored active', async (t) => {
  const wallet = keypairFromSeed(randomBytes(32));
  const s = { user: userByWallet(wallet.address), venueState: new Map(), connectVenue: async () => {} } as any;
  const posts: { path: string; body: any }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (init?.method !== 'POST') return Response.json({ success: true, data: { account_equity: '1' } });
    posts.push({ path, body: JSON.parse(String(init.body)) });
    if (path === '/orders/cancel') return Response.json({ success: false, error: 'Order not found' }, { status: 400 }); // the probe
    return Response.json({ success: true, data: null });
  });
  const sign = (message: string, kp = wallet) => b58encode(kp.sign(new TextEncoder().encode(message)));

  await assert.rejects(live.agentSubmit(s, 'x'), { code: 'expired' }); // nothing asked yet
  const other = live.agentMessage(s);
  await assert.rejects(live.agentSubmit(s, sign(other.message, keypairFromSeed(randomBytes(32)))), { code: 'bad_signature' });
  assert.equal(posts.length, 0, 'a signature by another wallet never reaches Pacifica');

  const { message, agent } = live.agentMessage(s);
  assert.equal(JSON.parse(message).type, 'bind_agent_wallet');
  await live.agentSubmit(s, sign(message));
  const bind = posts.find((p) => p.path === '/agent/bind')!;
  assert.equal(bind.body.account, wallet.address);
  assert.equal(bind.body.agent_wallet, agent);
  assert.ok(verifyEd25519(new TextEncoder().encode(message), b58decode(bind.body.signature), b58decode(wallet.address)));
  assert.equal(posts.at(-1)!.body.agent_wallet, agent, 'the probe is signed by the new agent');
  assert.deepEqual({ ...get<object>('select key_pub, status from venue_keys where user_id = ? and venue = ?', s.user.id, 'pacifica') }, { key_pub: agent, status: 'active' });
});

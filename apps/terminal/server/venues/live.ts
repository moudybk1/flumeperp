// Venue connections for live mode (05-API §A.11): the Pacifica agent key (made here and bound by a wallet-signed
// message, or pasted) and builder approval, the
// Phoenix delegate (appointed and revoked by a wallet-signed transaction Flume builds and checks
// instruction by instruction), and the factory that turns a stored, sealed key into a live venue client.
import { randomBytes, randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { b58decode, b58encode, keypairFromSeed, openParts, parseSecret, sealParts, verifyEd25519 } from '../crypto.ts';
import { event, get, run } from '../db.ts';
import { midOf } from '../engine/markets.ts';
import type { Venue } from '../engine/router.ts';
import { setLiveFactory, type Session } from '../engine/session.ts';
import type { MarketFeed } from './feed.ts';
import { pacificaLive, pacificaPost, pacificaRead, probeAgent, signedMessage } from './pacifica-live.ts';
import { compileLegacy, hasAccount, phoenixClient, phoenixLive, positionAuthority, returnDelegateSol, sameIntent, sdk, sendAndConfirm, solBalance, transferIx } from './phoenix-live.ts';
import { VenueError } from './types.ts';

export class LiveError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type KeyRow = { user_id: number; venue: Venue; account: string; key_pub: string; enc: Uint8Array; iv: Uint8Array; tag: Uint8Array; status: string; created_at: number };
const keyRow = (uid: number, v: Venue) => get<KeyRow>('select * from venue_keys where user_id = ? and venue = ?', uid, v);
const unseal = (r: KeyRow) => openParts(config.masterKey, { enc: new Uint8Array(r.enc), iv: new Uint8Array(r.iv), tag: new Uint8Array(r.tag) });
function storeKey(uid: number, v: Venue, account: string, pub: string, secret: Uint8Array, status: 'pending' | 'active') {
  const { enc, iv, tag } = sealParts(config.masterKey, secret);
  run(
    `insert into venue_keys (user_id, venue, account, key_pub, enc, iv, tag, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(user_id, venue) do update set account = excluded.account, key_pub = excluded.key_pub, enc = excluded.enc, iv = excluded.iv, tag = excluded.tag, status = excluded.status, created_at = excluded.created_at`,
    uid, v, account, pub, enc, iv, tag, status, Date.now(),
  );
}

let feedOf: (v: Venue) => MarketFeed = () => {
  throw new Error('live.init not called');
};
const approved = new Map<number, boolean>(); // Pacifica builder approval, per user, as last read
const builderPending = new Map<number, { message: string; data: { builder_code: string; max_fee_rate: string }; timestamp: number }>();
const agentPending = new Map<number, { message: string; timestamp: number; seed: Uint8Array; agent: string }>();
const delegationPending = new Map<number, { purpose: 'delegate' | 'revoke'; messageBytes: Uint8Array; delegate: string; expires: number }>();
const maxFeeRate = () => (config.pacificaBuilderFeeBps / 10_000).toString();
// The approval's signed expiry_window: Pacifica's default, the one window its docs show working. Flume takes the
// signature back for 5 s less, so a late one is refused here with a clear message instead of by Pacifica.
const BUILDER_WINDOW_MS = 30_000;

/** A base58 signature by the signed-in wallet over `message`, or a LiveError. */
function walletSigned(s: Session, message: string, signature: unknown): asserts signature is string {
  if (typeof signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{1,88}$/.test(signature)) throw new LiveError(400, 'bad_signature', 'The signature is not readable.');
  if (!verifyEd25519(new TextEncoder().encode(message), b58decode(signature), b58decode(s.user.wallet))) throw new LiveError(401, 'bad_signature', 'The signature does not match the wallet.');
}

/** Check the agent with a signed test request, then seal its 32-byte seed and connect Pacifica. */
async function adoptAgent(s: Session, seed: Uint8Array) {
  const kp = keypairFromSeed(seed);
  try {
    await probeAgent({ network: config.pacificaNetwork, wallet: s.user.wallet, agent: kp, builderCode: null });
    await pacificaRead(config.pacificaNetwork, `/account?account=${s.user.wallet}`);
  } catch (e) {
    const v = e as VenueError;
    event(s.user.id, 'venue_key_refused', { venue: 'pacifica', reason: v.message });
    if (v.code === 'no_account') throw new LiveError(400, 'no_account', `No Pacifica account for ${s.user.wallet}. Deposit on Pacifica first.`);
    if (v.code === 'unavailable' || v.code === 'rate_limited') throw new LiveError(503, 'unavailable', v.message);
    throw new LiveError(400, 'bad_key', v.message.startsWith('Pacifica refused') ? v.message : `Pacifica refused the agent key: ${v.message}`);
  }
  storeKey(s.user.id, 'pacifica', s.user.wallet, kp.address, seed, 'active');
  event(s.user.id, 'venue_key_added', { venue: 'pacifica', pubkey: kp.address });
  await s.connectVenue('pacifica');
  return { venue: 'pacifica', pubkey: kp.address, status: s.venueState.get('pacifica') };
}

async function isBuilderApproved(wallet: string) {
  if (!config.pacificaBuilderCode) return false;
  const list = await pacificaRead(config.pacificaNetwork, `/account/builder_codes/approvals?account=${wallet}`).catch(() => []);
  return (Array.isArray(list) ? list : []).some((a: any) => String(a.builder_code ?? a.code).toLowerCase() === config.pacificaBuilderCode!.toLowerCase());
}

export const live = {
  init(f: (v: Venue) => MarketFeed) {
    feedOf = f;
    // Live clients from the sealed keys; a revoked or missing key means not connected.
    setLiveFactory(async (v, user, fillsSince) => {
      const r = keyRow(user.id, v);
      if (!r || r.status !== 'active') return null;
      const secret = unseal(r);
      if (v === 'pacifica') {
        const ok = await isBuilderApproved(user.wallet);
        approved.set(user.id, ok);
        return pacificaLive({ network: config.pacificaNetwork, wallet: user.wallet, agent: keypairFromSeed(secret.subarray(0, 32)), builderCode: ok ? config.pacificaBuilderCode : null, builderFeeBps: config.pacificaBuilderFeeBps, mid: (sym) => midOf(feedOf('pacifica'), sym), fillsSince });
      }
      return phoenixLive({
        wallet: user.wallet,
        delegateSecret: secret,
        feePayerSecret: config.phoenixFeePayer ? b58decode(config.phoenixFeePayer) : null,
        mid: (sym) => midOf(feedOf('phoenix'), sym),
        markets: config.markets,
        fillsSince,
      });
    });
  },

  venues(s: Session) {
    return (['pacifica', 'phoenix'] as Venue[]).map((v) => {
      const r = keyRow(s.user.id, v);
      return { venue: v, name: v === 'pacifica' ? 'Pacifica' : 'Phoenix', key: r ? { pubkey: r.key_pub, status: r.status, addedAt: r.created_at } : null, state: s.venueState.get(v) };
    });
  },

  // ── Pacifica agent key ─────────────────────────────────────────────────────
  async addPacificaKey(s: Session, secret: unknown) {
    if (typeof secret !== 'string' || !secret.trim()) throw new LiveError(400, 'bad_key', 'Paste the agent private key.');
    let kp;
    try {
      kp = parseSecret(secret);
    } catch {
      throw new LiveError(400, 'bad_key', 'That key is damaged: it is not a 32- or 64-byte Solana secret, or its halves do not match.');
    }
    if (kp.address === s.user.wallet) throw new LiveError(400, 'main_key', "That is your wallet's own key. Flume refuses it: create an agent key on Pacifica instead.");
    return adoptAgent(s, keypairSeed(secret));
  },

  /** A fresh agent key, made here and never shown, and the bind_agent_wallet message the wallet signs for it (25 s). */
  agentMessage(s: Session) {
    const seed = new Uint8Array(randomBytes(32));
    const agent = keypairFromSeed(seed).address;
    const timestamp = Date.now();
    const message = signedMessage('bind_agent_wallet', { agent_wallet: agent }, timestamp, BUILDER_WINDOW_MS);
    agentPending.set(s.user.id, { message, timestamp, seed, agent });
    return { message, agent };
  },

  /** Bind the agent to the signed-in wallet's Pacifica account with the wallet's signature, then adopt it. */
  async agentSubmit(s: Session, signature: unknown) {
    const p = agentPending.get(s.user.id);
    if (!p || Date.now() - p.timestamp > BUILDER_WINDOW_MS - 5_000) throw new LiveError(400, 'expired', 'That request expired: sign within 25 seconds. Try again.');
    agentPending.delete(s.user.id);
    walletSigned(s, p.message, signature);
    try {
      await pacificaPost(config.pacificaNetwork, '/agent/bind', { account: s.user.wallet, signature, timestamp: p.timestamp, expiry_window: BUILDER_WINDOW_MS, agent_wallet: p.agent });
    } catch (e) {
      const v = e as VenueError;
      event(s.user.id, 'venue_key_refused', { venue: 'pacifica', reason: v.message });
      if (v.code === 'no_account' || /first deposit/i.test(v.message)) throw new LiveError(400, 'no_account', `No Pacifica account for ${s.user.wallet}. Deposit on Pacifica first.`);
      throw new LiveError(v.code === 'unavailable' || v.code === 'rate_limited' ? 503 : 400, 'rejected', `Pacifica did not bind the agent: ${v.message}`);
    }
    event(s.user.id, 'agent_bound', { venue: 'pacifica', agent: p.agent });
    return adoptAgent(s, p.seed);
  },

  async removePacificaKey(s: Session) {
    run("delete from venue_keys where user_id = ? and venue = 'pacifica'", s.user.id);
    event(s.user.id, 'venue_key_removed', { venue: 'pacifica' });
    await s.connectVenue('pacifica');
    return { ok: true };
  },

  async builderState(s: Session) {
    const ok = config.pacificaBuilderCode ? await isBuilderApproved(s.user.wallet) : false;
    approved.set(s.user.id, ok);
    return { code: config.pacificaBuilderCode, approved: ok, maxFeeRate: maxFeeRate() };
  },

  /** The approve_builder_code message the wallet itself signs (agent_wallet null), taken back for 25 s. */
  builderMessage(s: Session) {
    if (!config.pacificaBuilderCode) throw new LiveError(400, 'not_configured', 'This server has no Pacifica builder code.');
    const data = { builder_code: config.pacificaBuilderCode, max_fee_rate: maxFeeRate() };
    const timestamp = Date.now();
    const message = signedMessage('approve_builder_code', data, timestamp, BUILDER_WINDOW_MS);
    builderPending.set(s.user.id, { message, data, timestamp });
    return { message, maxFeeRate: data.max_fee_rate };
  },

  async builderSubmit(s: Session, signature: unknown) {
    const p = builderPending.get(s.user.id);
    if (!p || Date.now() - p.timestamp > BUILDER_WINDOW_MS - 5_000) throw new LiveError(400, 'expired', 'That approval expired: sign within 25 seconds. Try again.');
    builderPending.delete(s.user.id);
    walletSigned(s, p.message, signature);
    try {
      await pacificaPost(config.pacificaNetwork, '/account/builder_codes/approve', { account: s.user.wallet, agent_wallet: null, signature, timestamp: p.timestamp, expiry_window: BUILDER_WINDOW_MS, ...p.data });
    } catch (e) {
      throw new LiveError(400, 'rejected', (e as Error).message);
    }
    event(s.user.id, 'builder_approved', { code: p.data.builder_code, maxFeeRate: p.data.max_fee_rate });
    await s.connectVenue('pacifica'); // orders now carry the code
    return { approved: true };
  },

  // ── Phoenix delegate ───────────────────────────────────────────────────────
  async delegateState(s: Session) {
    const r = keyRow(s.user.id, 'phoenix');
    const [account, sol] = await Promise.all([hasAccount(s.user.wallet).catch(() => false), r ? solBalance(r.key_pub).catch(() => null) : Promise.resolve(null)]);
    return { delegate: r?.key_pub ?? null, status: r?.status ?? 'none', feePayer: config.phoenixFeePayer ? 'flume' : 'delegate', delegateSol: sol, account, builderFee: true };
  },

  /** Build the unsigned legacy transaction the wallet signs: DelegateTrader (and SOL for fees), or the revoke. */
  async delegateBuild(s: Session, revoke: boolean) {
    if (!(await hasAccount(s.user.wallet).catch(() => false))) throw new LiveError(400, 'no_account', 'No Phoenix account for this wallet yet. Open and fund it on phoenix.trade first.');
    let r = keyRow(s.user.id, 'phoenix');
    if (revoke && !r) throw new LiveError(404, 'no_delegate', 'Flume holds no Phoenix delegate for this wallet.');
    let delegate = r?.key_pub;
    if (!r) {
      // A fresh delegate, generated here and never displayed: 64-byte secret = seed ‖ public key.
      const seed = randomBytes(32);
      const kp = keypairFromSeed(seed);
      storeKey(s.user.id, 'phoenix', s.user.wallet, kp.address, Uint8Array.from([...seed, ...kp.publicKey]), 'pending');
      r = keyRow(s.user.id, 'phoenix')!;
      delegate = kp.address;
    }
    try {
      const { kit } = await sdk();
      const c = await phoenixClient();
      const ixs: unknown[] = [];
      let fundsDelegateSol = 0;
      if (!revoke && !config.phoenixFeePayer && (await solBalance(delegate!)) < 0.005) {
        ixs.push(await transferIx(s.user.wallet, delegate!, 10_000_000n)); // 0.01 SOL for the delegate's fees
        fundsDelegateSol = 0.01;
      }
      ixs.push(await c.ixs.buildDelegateTrader({ traderWallet: s.user.wallet, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: revoke ? s.user.wallet : delegate }));
      const tx = await compileLegacy(s.user.wallet, ixs);
      delegationPending.set(s.user.id, { purpose: revoke ? 'revoke' : 'delegate', messageBytes: new Uint8Array(tx.messageBytes), delegate: delegate!, expires: Date.now() + 120_000 });
      return { purpose: revoke ? 'revoke' : 'delegate', delegate, fundsDelegateSol, transaction: kit.getBase64EncodedWireTransaction(tx) };
    } catch (e) {
      if (e instanceof VenueError && e.code === 'not_installed') throw new LiveError(503, 'unavailable', e.message);
      throw new LiveError(503, 'unavailable', `Phoenix trading is not available: ${(e as Error).message}`);
    }
  },

  /** Check the wallet-signed transaction against what Flume built (wallet-added checks and fees allowed), then land it. */
  async delegateSubmit(s: Session, transaction: unknown) {
    const p = delegationPending.get(s.user.id);
    if (!p || p.expires < Date.now()) throw new LiveError(400, 'expired', 'That request expired. Try again.');
    if (typeof transaction !== 'string') throw new LiveError(400, 'bad_transaction', 'The returned transaction cannot be read.');
    const { kit } = await sdk();
    let tx: any;
    try {
      tx = kit.getTransactionDecoder().decode(kit.getBase64Encoder().encode(transaction));
    } catch {
      throw new LiveError(400, 'bad_transaction', 'The returned transaction cannot be read.');
    }
    if (!(await sameIntent(p.messageBytes, new Uint8Array(tx.messageBytes)))) {
      throw new LiveError(400, 'changed', 'The wallet returned a different transaction from the one Flume built. Nothing was sent.');
    }
    const sig = tx.signatures?.[s.user.wallet];
    if (!sig || !verifyEd25519(new Uint8Array(tx.messageBytes), new Uint8Array(sig), b58decode(s.user.wallet))) {
      throw new LiveError(400, 'unsigned', 'The transaction is missing the wallet signature.');
    }
    delegationPending.delete(s.user.id);
    let signature: string;
    try {
      signature = await sendAndConfirm(tx);
    } catch (e) {
      throw new LiveError(400, 'not_landed', `Solana did not accept or confirm the transaction: ${(e as Error).message}`);
    }
    const r = keyRow(s.user.id, 'phoenix');
    if (p.purpose === 'delegate') {
      const pa = await positionAuthority(s.user.wallet).catch(() => null);
      run("update venue_keys set status = 'active' where user_id = ? and venue = 'phoenix'", s.user.id);
      event(s.user.id, 'delegation_signed', { delegate: p.delegate, signature, confirmedAuthority: pa });
      await s.connectVenue('phoenix');
      return { signature, delegate: p.delegate, status: 'active' };
    }
    // Revoke: the wallet is its own position authority again; return the delegate's SOL, drop the key. A key whose SOL
    // did not come back is kept (revoked): dropping it would strand the SOL, and revoking again retries the return.
    let kept = false;
    if (r) {
      try {
        await returnDelegateSol(unseal(r), s.user.wallet);
      } catch (e) {
        kept = true;
        event(s.user.id, 'delegate_sol_not_returned', { error: (e as Error).message });
      }
    }
    if (kept) run("update venue_keys set status = 'revoked' where user_id = ? and venue = 'phoenix'", s.user.id);
    else run("delete from venue_keys where user_id = ? and venue = 'phoenix'", s.user.id);
    event(s.user.id, 'delegation_revoked', { delegate: p.delegate, signature });
    await s.connectVenue('phoenix');
    return { signature, delegate: p.delegate, status: 'revoked', solReturned: !kept };
  },
};

/** The 32-byte seed of a pasted secret (any accepted format), the only part the vault stores for Pacifica. */
function keypairSeed(secret: string) {
  const text = secret.trim();
  const bytes = text.startsWith('[') ? Uint8Array.from(JSON.parse(text) as number[]) : b58decode(text);
  return bytes.subarray(0, 32);
}

void randomUUID;
void b58encode;

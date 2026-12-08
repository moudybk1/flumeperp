// Phoenix live client (05-API §B.2) through Ellipsis Labs' Rise SDK and @solana/kit, both optional
// dependencies loaded only here (live mode). Orders are Solana transactions signed by Flume's delegate,
// the trader account's position authority; withdrawals stay with the wallet.
import { config } from '../config.ts';
import type { Venue } from '../engine/router.ts';
import { getJson } from './feed.ts';
import { VenueError, type AccountState, type OrderRequest, type VenueClient, type VenueFill } from './types.ts';

const API = 'https://perp-api.phoenix.trade/v1';
type Sdk = { rise: any; kit: any };
let sdkP: Promise<Sdk> | null = null;
let clientP: Promise<any> | null = null;

export function sdk(): Promise<Sdk> {
  sdkP ??= Promise.all([import('@ellipsis-labs/rise'), import('@solana/kit')])
    .then(([rise, kit]) => ({ rise, kit }))
    .catch(() => {
      sdkP = null;
      throw new VenueError('not_installed', 'Phoenix trading is not installed on this server (npm install with optional dependencies).');
    });
  return sdkP;
}
// Every Solana RPC call gives up after 15 s: a stalled node must not hold a plan step or the Kill for minutes.
const RPC_MS = 15_000;
const limit = () => ({ abortSignal: AbortSignal.timeout(RPC_MS) });
/** The same limit for SDK calls that reach the RPC on their own. */
function timed<T>(p: Promise<T>, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => (t = setTimeout(() => no(new VenueError('unavailable', `${what}: the Solana RPC did not answer within ${RPC_MS / 1000} s.`)), RPC_MS)));
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

export async function phoenixClient() {
  clientP ??= sdk().then(async ({ rise }) => {
    const c = rise.createPhoenixClient({ rpcUrl: config.rpcUrl, ws: false });
    await timed(c.exchange.ready(), 'Phoenix markets');
    return c;
  });
  clientP.catch(() => (clientP = null));
  return clientP;
}
export async function rpc() {
  const { kit } = await sdk();
  return kit.createSolanaRpc(config.rpcUrl);
}

// ── chain helpers ────────────────────────────────────────────────────────────
const LAMPORTS = 1_000_000_000;

export async function solBalance(addr: string) {
  const { kit } = await sdk();
  const { value } = await (await rpc()).getBalance(kit.address(addr)).send(limit());
  return Number(value) / LAMPORTS;
}

/** A SystemProgram transfer instruction (index 2: lamports as u64 LE). */
export async function transferIx(from: string, to: string, lamports: bigint) {
  const { kit } = await sdk();
  const data = new Uint8Array(12);
  const dv = new DataView(data.buffer);
  dv.setUint32(0, 2, true);
  dv.setBigUint64(4, lamports, true);
  return {
    programAddress: kit.address('11111111111111111111111111111111'),
    accounts: [
      { address: kit.address(from), role: kit.AccountRole.WRITABLE_SIGNER },
      { address: kit.address(to), role: kit.AccountRole.WRITABLE },
    ],
    data,
  };
}

const CU_LIMIT = 400_000;
/** A legacy transaction: compute budget (400,000 units, configured unit price) then the instructions. */
export async function compileLegacy(feePayer: string, ixs: unknown[]) {
  const { rise, kit } = await sdk();
  const { value: bh } = await (await rpc()).getLatestBlockhash({ commitment: 'confirmed' }).send(limit());
  const price = new Uint8Array(9);
  price[0] = 3;
  new DataView(price.buffer).setBigUint64(1, BigInt(config.priorityMicroLamports), true);
  const cuPrice = { programAddress: kit.address('ComputeBudget111111111111111111111111111111'), data: price };
  const msg = kit.pipe(
    kit.createTransactionMessage({ version: 'legacy' }),
    (m: any) => kit.setTransactionMessageFeePayer(kit.address(feePayer), m),
    (m: any) => kit.setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m: any) => kit.appendTransactionMessageInstructions([rise.buildSetComputeUnitLimitIx(CU_LIMIT), cuPrice, ...ixs], m),
  );
  return kit.compileTransaction(msg);
}

// Wallets may add these to a transaction they sign (Phantom adds Lighthouse assertions and may set its own
// priority fee): they only check or price the transaction, so they are left out when comparing intent.
const WALLET_ADDED = new Set(['ComputeBudget111111111111111111111111111111', 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95']);

/** True when a wallet-returned message pays from the same fee payer and runs Flume's instructions unchanged, in order. */
export async function sameIntent(built: Uint8Array, returned: Uint8Array) {
  const { kit } = await sdk();
  const dec = kit.getCompiledTransactionMessageDecoder();
  const intent = (bytes: Uint8Array) => {
    const m = dec.decode(bytes);
    if (m.addressTableLookups?.length) return null; // accounts not in the message: cannot be compared here
    const at = (i: number) => m.staticAccounts[i];
    const ixs = m.instructions
      .filter((ix: any) => !WALLET_ADDED.has(at(ix.programAddressIndex)))
      .map((ix: any) => [at(ix.programAddressIndex), ...(ix.accountIndices ?? []).map(at), Buffer.from(ix.data ?? []).toString('hex')].join(' '));
    return [at(0), ...ixs].join('\n');
  };
  try {
    const a = intent(built);
    return a !== null && a === intent(returned);
  } catch {
    return false;
  }
}

/** Send a fully signed transaction and wait (up to 45 s) for confirmation. */
export async function sendAndConfirm(signed: any) {
  const { kit } = await sdk();
  const r = await rpc();
  const sig = kit.getSignatureFromTransaction(signed);
  try {
    await r.sendTransaction(kit.getBase64EncodedWireTransaction(signed), { encoding: 'base64', maxRetries: 3n, preflightCommitment: 'confirmed' }).send(limit());
  } catch (e) {
    // No answer is not a refusal: the transaction may be on its way, so its status is still read below.
    if ((e as Error).name !== 'TimeoutError') throw new VenueError('rejected', `Solana did not accept the transaction: ${(e as Error).message}`);
  }
  for (const end = Date.now() + 45_000; Date.now() < end; ) {
    await new Promise((res) => setTimeout(res, 1000));
    const value = await r.getSignatureStatuses([sig]).send({ abortSignal: AbortSignal.timeout(5_000) }).then((x: any) => x.value, () => null);
    const st = value?.[0];
    if (st?.err) throw new VenueError('rejected', `The transaction failed on Solana: ${JSON.stringify(st.err, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`);
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return sig as string;
  }
  throw new VenueError('unavailable', `Not confirmed within 45 s (${sig}). Check it on a Solana explorer.`);
}

// ── Phoenix reads ────────────────────────────────────────────────────────────
export async function traderState(wallet: string) {
  return getJson(`${API}/trader/state/${wallet}?traderPdaIndex=0`);
}
export async function hasAccount(wallet: string) {
  const s = await traderState(wallet);
  return (s?.snapshot?.subaccounts?.length ?? 0) > 0 && s?.snapshot?.capabilities?.state !== 'uninitialized';
}
/** The trader account's current position authority, read from chain. */
export async function positionAuthority(wallet: string) {
  const { rise } = await sdk();
  const c = await phoenixClient();
  const pda = await c.pda.getTraderAddress({ authority: wallet, traderPdaIndex: 0, subaccountIndex: 0, phoenixProgramAddress: c.pda.getProgramAddress() });
  const acct: any = await timed(c.rpc.accounts.fetchAccount(pda), 'Phoenix trader account');
  const data = acct?.data ?? acct;
  return data ? String(rise.getTraderDecoder().decode(data).positionAuthority) : null;
}

let lotsP: Promise<Map<string, number>> | null = null;
const lotDecimals = () => {
  lotsP ??= getJson(`${API}/view/exchange/markets`).then((ms: any[]) => new Map(ms.map((m) => [m.symbol, m.baseLotsDecimals as number])));
  lotsP.catch(() => (lotsP = null));
  return lotsP;
};
const num = (x: any) => (x == null ? 0 : typeof x === 'number' ? x : typeof x === 'object' ? Number(x.ui ?? x.value ?? 0) : Number(x));

/**
 * One fill from GET /users/{wallet}/trades_v2. Its baseLotsDelta is already in base units despite the name ("0.23" for
 * 23 SOL lots, read off mainnet 2026-12-08): dividing it by the lot decimals booked every fill 100 times too small.
 */
export function phoenixFill(t: any): VenueFill {
  const delta = num(t.baseLotsDelta);
  return {
    id: `phoenix:${t.fillId ?? `${t.signature}:${t.marketSymbol}`}`,
    venue: 'phoenix',
    sym: t.marketSymbol,
    side: delta > 0 ? 'buy' : 'sell',
    size: Math.abs(delta),
    price: num(t.price),
    fee: Math.abs(num(t.fees)),
    liquidity: String(t.liquidity ?? '').toLowerCase().includes('maker') ? 'maker' : 'taker',
    orderRef: t.signature ?? null,
    ts: typeof t.timestamp === 'number' ? t.timestamp * (t.timestamp < 1e12 ? 1000 : 1) : Date.parse(t.timestamp),
  };
}

export type PhoenixOptions = {
  wallet: string; // the trader account's authority
  delegateSecret: Uint8Array; // 64 bytes, held only in memory while the session runs
  feePayerSecret: Uint8Array | null; // operator pays fees when set
  mid: (sym: string) => number | null;
  markets: string[];
  fillsSince?: number; // read fills from here (ms); default: now
};

export function phoenixLive(o: PhoenixOptions): VenueClient {
  const venue: Venue = 'phoenix';
  let last: AccountState | null = null;
  let timer: NodeJS.Timeout | undefined;
  const since = o.fillsSince ?? Date.now();
  const seen = new Set<string>();
  const listeners: ((f: VenueFill) => void)[] = [];
  let keys: { delegate: any; delegateAddr: string; payer: any; payerAddr: string } | null = null;

  async function signers() {
    if (keys) return keys;
    const { kit } = await sdk();
    const delegate = await kit.createKeyPairFromBytes(o.delegateSecret);
    const delegateAddr = String(await kit.getAddressFromPublicKey(delegate.publicKey));
    const payer = o.feePayerSecret ? await kit.createKeyPairFromBytes(o.feePayerSecret) : delegate;
    const payerAddr = o.feePayerSecret ? String(await kit.getAddressFromPublicKey(payer.publicKey)) : delegateAddr;
    return (keys = { delegate, delegateAddr, payer, payerAddr });
  }

  async function refresh(): Promise<AccountState> {
    const [s, dec] = await Promise.all([traderState(o.wallet), lotDecimals()]);
    const sub = s?.snapshot?.subaccounts?.find((x: any) => x.subaccountIndex === 0) ?? s?.snapshot?.subaccounts?.[0];
    if (!sub) throw new VenueError('no_account', 'No Phoenix account for this wallet yet. Open and fund it on phoenix.trade first.');
    const equity = num(sub.margin?.portfolioValue ?? sub.margin?.effectiveCollateral ?? sub.collateral);
    const initial = num(sub.margin?.initialMargin);
    last = {
      equityUsd: equity,
      availableUsd: equity - initial,
      positions: (sub.positions ?? []).map((p: any) => ({ sym: p.symbol, size: num(p.basePositionLots) / 10 ** (dec.get(p.symbol) ?? 0), entryPrice: num(p.entryPriceUsd) })).filter((p: any) => p.size !== 0),
      orders: [], // market orders only through the delegate; resting orders live on Pacifica
      at: Date.now(),
    };
    return last;
  }

  async function pollFills() {
    const r = await getJson(`${API}/users/${o.wallet}/trades_v2?trader_pda_index=0&subaccount_index=0&limit=100`);
    for (const t of r?.data ?? r?.trades ?? (Array.isArray(r) ? r : [])) {
      const f = phoenixFill(t);
      const fresh = !seen.has(f.id) && f.ts >= since - 5_000;
      seen.add(f.id);
      if (fresh) for (const cb of listeners) cb(f);
    }
  }

  async function needSol() {
    const k = await signers();
    if (o.feePayerSecret) return;
    if ((await solBalance(k.delegateAddr)) < 0.002) {
      throw new VenueError('rejected', `Flume's Phoenix delegate (${k.delegateAddr.slice(0, 4)}…${k.delegateAddr.slice(-4)}) needs SOL for transaction fees: send it 0.01 SOL.`);
    }
  }

  async function sendIxs(ixs: unknown[], onRef?: (ref: string) => void) {
    const { kit } = await sdk();
    const k = await signers();
    const tx = await compileLegacy(k.payerAddr, ixs);
    const signed = await kit.signTransaction(o.feePayerSecret ? [k.payer, k.delegate] : [k.delegate], tx);
    onRef?.(kit.getSignatureFromTransaction(signed)); // the journal holds the signature before it is sent
    return sendAndConfirm(signed);
  }

  const client: VenueClient = {
    venue,
    async connect() {
      const k = await signers();
      const pa = await positionAuthority(o.wallet);
      if (pa !== k.delegateAddr) throw new VenueError('revoked', "Phoenix refused Flume's delegate (the account names another position authority). Delegate trading again on the Venues page.");
      const s = await refresh();
      timer ??= setInterval(() => void pollFills().catch(() => {}), 5_000); // the session refreshes the account on its own tick
      void pollFills().catch(() => {}); // the fills since the last order, at once
      timer.unref();
      return s;
    },
    close() {
      clearInterval(timer);
      timer = undefined;
    },
    state: () => last,
    refresh,
    async place(r: OrderRequest) {
      if (r.type !== 'market') throw new VenueError('rejected', 'Limit orders rest on Pacifica.');
      await needSol();
      const { rise } = await sdk();
      const c = await phoenixClient();
      const k = await signers();
      const dec = (await lotDecimals()).get(r.sym) ?? 0;
      const baseUnits = (Math.floor(r.size * 10 ** dec + 1e-9) / 10 ** dec).toFixed(dec);
      if (Number(baseUnits) <= 0) throw new VenueError('rejected', `The size is below Phoenix's lot for ${r.sym}.`);
      const m = o.mid(r.sym);
      const priceLimitUsd = m ? (r.side === 'buy' ? m * (1 + r.slippageBps / 10_000) : m * (1 - r.slippageBps / 10_000)) : null;
      const orderPacket = await c.orderPackets.buildMarketOrderPacket({
        symbol: r.sym,
        side: r.side === 'buy' ? rise.Side.Bid : rise.Side.Ask,
        baseUnits,
        ...(priceLimitUsd ? { priceLimitUsd: priceLimitUsd.toFixed(6) } : {}),
        ...(r.reduceOnly ? { orderFlags: rise.OrderFlags.ReduceOnly } : {}),
      });
      const ix = await c.ixs.placeMarketOrder({ authority: o.wallet, positionAuthority: k.delegateAddr, symbol: r.sym, orderPacket, traderPdaIndex: 0, traderSubaccountIndex: 0 });
      const sig = await sendIxs([ix], r.onRef);
      return { ref: sig, status: 'sent' };
    },
    async cancel() {
      throw new VenueError('rejected', 'Phoenix holds no resting Flume orders.');
    },
    async cancelAll() {
      // To verify: Phoenix does not document cancels by the position authority (MVP §10).
      await needSol();
      const c = await phoenixClient();
      const k = await signers();
      const ixs = await Promise.all(o.markets.map((symbol) => c.ixs.buildCancelAll({ authority: o.wallet, positionAuthority: k.delegateAddr, symbol, traderPdaIndex: 0, traderSubaccountIndex: 0 })));
      await sendIxs(ixs);
    },
    async flatten(slippageBps) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const s = await refresh();
        const open = s.positions.filter((p) => p.size !== 0);
        if (!open.length) return;
        for (const p of open) {
          await client.place({ sym: p.sym, side: p.size > 0 ? 'sell' : 'buy', size: Math.abs(p.size), type: 'market', reduceOnly: true, slippageBps, clientId: crypto.randomUUID() }).catch(() => {});
        }
      }
      if ((await refresh()).positions.length) throw new VenueError('rejected', 'Phoenix positions remain after six attempts.');
    },
    onFill(cb) {
      listeners.push(cb);
    },
    // Collateral history of subaccount 0 (the one Flume trades), newest first: deposits, withdrawals, and transfers
    // between subaccounts, which move its equity too. The sign of a deposit or withdrawal comes from its category;
    // a transfer carries none in USD, only its signed USDC amount in base units (6 decimals).
    async transfers(sinceMs) {
      let usd = 0;
      let cursor = '';
      for (let page = 0; page < 5; page++) { // ponytail: 500 collateral events at most; page further if an account moves money that often
        const r = await getJson(`${API}/trader/${o.wallet}/collateral-history-v2?pdaIndex=0&limit=100${cursor ? `&nextCursor=${encodeURIComponent(cursor)}` : ''}`);
        const rows: any[] = Array.isArray(r?.data) ? r.data : [];
        for (const x of rows) {
          if (Date.parse(x.timestamp) < sinceMs || (x.traderSubaccountIndex ?? 0) !== 0) continue;
          if (x.category === 'deposit') usd += Math.abs(num(x.valueUsd));
          else if (x.category === 'withdrawal') usd -= Math.abs(num(x.valueUsd));
          else if (x.category === 'transfer' && x.symbol === 'USDC') usd += num(x.amount) / 1e6;
        }
        if (!r?.hasMore || !r.nextCursor || Date.parse(rows[rows.length - 1]?.timestamp) < sinceMs) break;
        cursor = String(r.nextCursor);
      }
      if (!Number.isFinite(usd)) throw new VenueError('unavailable', 'Phoenix collateral history is not readable.');
      return usd;
    },
  };
  return client;
}

/**
 * The fee of a transaction from compileLegacy, in lamports: 5,000 per signature plus the priority price on its
 * compute unit limit.
 */
export const txFee = (signatures: number, microLamports = config.priorityMicroLamports) =>
  5_000n * BigInt(signatures) + BigInt(Math.ceil((microLamports * CU_LIMIT) / 1_000_000));

/** Return what is left on a delegate to the wallet (after a revoke), minus the fee. */
export async function returnDelegateSol(delegateSecret: Uint8Array, wallet: string) {
  const { kit } = await sdk();
  const kp = await kit.createKeyPairFromBytes(delegateSecret);
  const addr = String(await kit.getAddressFromPublicKey(kp.publicKey));
  const { value } = await (await rpc()).getBalance(kit.address(addr)).send(limit());
  const bal = BigInt(value);
  // The exact fee, so the balance ends at 0: Solana refuses a transfer that leaves a balance under rent-exempt.
  const fee = txFee(1); // the delegate alone signs and pays
  if (bal <= fee) return null;
  const tx = await compileLegacy(addr, [await transferIx(addr, wallet, bal - fee)]);
  return sendAndConfirm(await kit.signTransaction([kp], tx));
}

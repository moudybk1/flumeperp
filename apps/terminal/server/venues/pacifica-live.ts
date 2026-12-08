// Pacifica live client (05-API §B.1). Every POST is signed with the user's agent key: the message
// {type, timestamp, expiry_window, data} with keys sorted at every level, compact JSON, ed25519,
// base58; the body is flat. Fills come from GET /trades/history, read when the account moves.
import { randomUUID } from 'node:crypto';
import { b58encode, type Keypair } from '../crypto.ts';
import type { Venue } from '../engine/router.ts';
import { getJson } from './feed.ts';
import { VenueError, type AccountState, type OpenOrder, type OrderRequest, type StopRequest, type VenueClient, type VenueFill } from './types.ts';

const REST = { mainnet: 'https://api.pacifica.fi/api/v1', testnet: 'https://test-api.pacifica.fi/api/v1' };
const TRANSFERS = new Set(['deposit', 'deposit_release', 'withdraw', 'subaccount_transfer', 'payout']); // money in or out, not trading

export const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;

/** The exact bytes Pacifica verifies. */
export const signedMessage = (type: string, data: object, timestamp: number, expiry_window = 30_000) =>
  JSON.stringify(sortKeys({ data, expiry_window, timestamp, type }));

/** A flat request body signed by `signer`; `agent` names the agent wallet, or null when the wallet itself signs. */
export function signedBody(type: string, data: Record<string, unknown>, account: string, signer: Keypair, agent: string | null) {
  const timestamp = Date.now();
  const signature = b58encode(signer.sign(new TextEncoder().encode(signedMessage(type, data, timestamp))));
  return { account, agent_wallet: agent, signature, timestamp, expiry_window: 30_000, ...data };
}

type Info = { lot: number; tick: number; minUsd: number; maxLeverage: number };
const infoCache = new Map<string, Promise<Map<string, Info>>>();
function marketInfo(network: 'mainnet' | 'testnet') {
  let p = infoCache.get(network);
  if (!p) {
    p = getJson(`${REST[network]}/info`).then((r) => {
      const m = new Map<string, Info>();
      for (const x of r.data ?? []) {
        if (x.instrument_type && x.instrument_type !== 'perpetual') continue;
        m.set(x.symbol, { lot: Number(x.lot_size), tick: Number(x.tick_size), minUsd: Number(x.min_order_size), maxLeverage: Number(x.max_leverage) });
      }
      return m;
    });
    p.catch(() => infoCache.delete(network));
    infoCache.set(network, p);
  }
  return p;
}
const decimals = (step: number) => Math.max(0, Math.round(-Math.log10(step)));
const onStep = (v: number, step: number, mode: 'floor' | 'round') => {
  const n = mode === 'floor' ? Math.floor(v / step + 1e-9) : Math.round(v / step);
  return (n * step).toFixed(decimals(step));
};

/**
 * Map a Pacifica error answer to a VenueError with Pacifica's own reason. Only a signed request refused for its key
 * is `revoked` (stored, never retried); any other 401/403 (a proxy, a rate guard) is passing, and retried.
 */
function venueError(status: number, body: any, signed: boolean): VenueError {
  const reason = String(body?.error ?? body?.message ?? `HTTP ${status}`);
  if (status === 429) return new VenueError('rate_limited', `Pacifica rate-limited the request: ${reason}`);
  if (status === 404 && /account not found/i.test(reason)) return new VenueError('no_account', reason);
  if (signed && /verification failed|signer_invalid|signature_verification|invalid signature|agent|unauthorized to sign/i.test(`${reason} ${body?.error_id ?? ''}`)) {
    return new VenueError('revoked', `Pacifica refused the agent key: ${reason}`);
  }
  if (status >= 500 || status === 401 || status === 403) return new VenueError('unavailable', `Pacifica unreachable: ${reason}`);
  return new VenueError('rejected', `Pacifica: ${reason}`);
}

export async function pacificaPost(network: 'mainnet' | 'testnet', path: string, body: object) {
  let res: Response;
  try {
    res = await fetch(`${REST[network]}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new VenueError('unavailable', `Pacifica unreachable: ${(e as Error).message}`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) throw venueError(res.status, data, true);
  return data?.data ?? data; // success answers come wrapped or bare
}

async function pacificaGet(network: 'mainnet' | 'testnet', path: string, whole = false) {
  let res: Response;
  try {
    res = await fetch(`${REST[network]}${path}`, { signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new VenueError('unavailable', `Pacifica unreachable: ${(e as Error).message}`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) throw venueError(res.status, data, false);
  return whole ? data : (data?.data ?? data);
}

export type PacificaOptions = {
  network: 'mainnet' | 'testnet';
  wallet: string; // the account (main wallet)
  agent: Keypair; // signs every order
  builderCode: string | null; // only once the wallet approved it
  builderFeeBps?: number; // what the builder code adds to each order
  mid?: (sym: string) => number | null; // values a market order against Pacifica's minimum
  fillsSince?: number; // read fills from here (ms); default: now
};

/** Sign a test cancel with a random client id: proves Pacifica accepts this agent for this account. */
export async function probeAgent(o: PacificaOptions) {
  try {
    await pacificaPost(o.network, '/orders/cancel', signedBody('cancel_order', { symbol: 'BTC', client_order_id: randomUUID() }, o.wallet, o.agent, o.agent.address));
  } catch (e) {
    // The order does not exist: the signature itself was accepted.
    if (e instanceof VenueError && e.code === 'rejected') return;
    throw e;
  }
}

export function pacificaLive(o: PacificaOptions): VenueClient {
  const venue: Venue = 'pacifica';
  let last: AccountState | null = null;
  let timer: NodeJS.Timeout | undefined;
  let since = o.fillsSince ?? Date.now(); // older fills are history, not news
  const seen = new Set<string>();
  const listeners: ((f: VenueFill) => void)[] = [];
  const leverageSet = new Map<string, number>();
  let fillsRead = ''; // positions and order fills as of the last fills read
  let fillsDue = 0; // reads still owed since the account last moved without a new fill showing
  let freshAt = 0; // when a read last found a new fill
  const post = (path: string, type: string, data: Record<string, unknown>) => pacificaPost(o.network, path, signedBody(type, data, o.wallet, o.agent, o.agent.address));

  async function refresh(): Promise<AccountState> {
    const [acct, positions, orders] = await Promise.all([
      pacificaGet(o.network, `/account?account=${o.wallet}`),
      pacificaGet(o.network, `/positions?account=${o.wallet}`),
      pacificaGet(o.network, `/orders?account=${o.wallet}`).catch(() => []),
    ]);
    last = {
      equityUsd: Number(acct.account_equity ?? acct.balance ?? 0),
      availableUsd: Number(acct.available_to_spend ?? 0),
      // Spot SOL on deposit, inside account_equity (0.019908 balance + 30.455 spot = 30.474908 equity, read 2026-12-08).
      collateralUsd: acct.spot_market_value == null ? null : Number(acct.spot_market_value),
      positions: (positions ?? []).map((p: any) => ({ sym: p.symbol, size: Number(p.amount) * (p.side === 'ask' ? -1 : 1), entryPrice: Number(p.entry_price) })),
      orders: (orders ?? []).map((x: any): OpenOrder => {
        // Stop and take-profit orders list here too (order_type stop_loss_* or take_profit_*, the latter seen live as
        // take_profit_market); a market one has no price of its own.
        const trigger = /^(stop|take_profit)/.test(String(x.order_type ?? '')) && Number(x.stop_price) > 0 ? Number(x.stop_price) : undefined;
        return {
          ref: x.client_order_id ?? String(x.order_id),
          sym: x.symbol,
          side: x.side === 'ask' ? 'sell' : 'buy',
          size: Number(x.initial_amount ?? x.amount),
          filled: Number(x.filled_amount ?? 0),
          price: Number(x.price ?? x.initial_price) || (trigger ?? 0),
          reduceOnly: !!x.reduce_only,
          external: !x.client_order_id,
          at: Number(x.created_at ?? Date.now()),
          ...(trigger !== undefined ? { trigger } : {}),
        };
      }),
      at: Date.now(),
    };
    // A fill moves a position or an order's filled amount. Fills are read only then: /trades/history costs about 10 of
    // the 100 credits a minute Pacifica gives an IP, and reading it every 5 s alone ran past that. The history can trail
    // the account: after a move it is read at up to four refreshes (20 s) until a new fill shows; the 60 s backstop after.
    // Once at connect, and once for a move a read has just explained.
    const moved = JSON.stringify([last.positions.map((p) => [p.sym, p.size]), last.orders.filter((x) => x.filled > 0).map((x) => [x.ref, x.filled])]);
    if (moved !== fillsRead) {
      fillsDue = fillsRead === '' || Date.now() - freshAt < 10_000 ? 1 : 4;
      fillsRead = moved;
    }
    if (fillsDue > 0) {
      fillsDue--;
      void pollFills().then(
        (n) => n > 0 && (fillsDue = 0),
        () => (fillsDue = Math.max(fillsDue, 1)), // a failed read is tried again on the next refresh
      );
    }
    return last;
  }

  /** Read the fills since the last one; returns how many were new. */
  async function pollFills() {
    const rows = await pacificaGet(o.network, `/trades/history?account=${o.wallet}&start_time=${since}&limit=100`);
    let fresh = 0;
    for (const t of rows ?? []) {
      const id = `pacifica:${t.history_id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      fresh++;
      freshAt = Date.now();
      since = Math.max(since, Number(t.created_at) - 60_000);
      const f: VenueFill = {
        id,
        venue,
        sym: t.symbol,
        side: t.side === 'open_long' || t.side === 'close_short' ? 'buy' : 'sell',
        size: Number(t.amount),
        price: Number(t.price),
        fee: Number(t.fee ?? 0),
        liquidity: t.event_type === 'fulfill_maker' ? 'maker' : 'taker',
        orderRef: t.client_order_id ?? (t.order_id != null ? String(t.order_id) : null),
        ts: Number(t.created_at),
      };
      for (const cb of listeners) cb(f);
    }
    return fresh;
  }

  return {
    venue,
    feeBps: o.builderCode ? (o.builderFeeBps ?? 0) : 0,
    async connect() {
      await probeAgent(o); // an agent Pacifica does not accept shows as revoked now, not at the first order
      const s = await refresh(); // 404 Account not found → no_account; reads the fills since the last order
      // The session refreshes the account on its own tick, which reads fills when the account moves. This catches a fill
      // that left positions and orders as they were (opened and closed between two ticks).
      // ponytail: reads the first 100 fills per poll, no cursor; follow next_cursor if an account ever fills faster.
      timer ??= setInterval(() => void pollFills().catch(() => {}), 60_000);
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
      const info = (await marketInfo(o.network)).get(r.sym);
      if (!info) throw new VenueError('rejected', `Pacifica does not list ${r.sym}.`);
      const amount = onStep(r.size, info.lot, 'floor');
      if (Number(amount) <= 0) throw new VenueError('rejected', `The size is below Pacifica's lot of ${info.lot} ${r.sym}.`);
      // Pacifica's minimum counts after the floor to its lot. Closes always go out.
      const px = r.price ?? o.mid?.(r.sym);
      if (!r.reduceOnly && px && Number(amount) * px < info.minUsd) {
        throw new VenueError('rejected', `$${(Number(amount) * px).toFixed(2)} after rounding to Pacifica's lot of ${info.lot} ${r.sym} is under its $${info.minUsd} minimum order.`);
      }
      if (!r.reduceOnly && r.leverage && leverageSet.get(r.sym) !== r.leverage) {
        try {
          await post('/account/leverage', 'update_leverage', { symbol: r.sym, leverage: Math.min(r.leverage, info.maxLeverage) });
        } catch (e) {
          // Pacifica only raises leverage while a position is open. The order still goes out at the leverage in
          // force: the account is cross-margined, so the setting moves the margin held, not the size or the risk.
          if (!(e instanceof VenueError && e.code === 'rejected')) throw e;
        }
        leverageSet.set(r.sym, r.leverage);
      }
      const common = { symbol: r.sym, amount, side: r.side === 'buy' ? 'bid' : 'ask', reduce_only: !!r.reduceOnly, client_order_id: r.clientId, ...(o.builderCode ? { builder_code: o.builderCode } : {}) };
      r.onRef?.(r.clientId);
      if (r.type === 'market') {
        const out = await post('/orders/create_market', 'create_market_order', { ...common, slippage_percent: (r.slippageBps / 100).toString() });
        return { ref: r.clientId, status: 'sent', venueOrderId: out?.order_id };
      }
      const price = onStep(r.price!, info.tick, 'round');
      await post('/orders/create', 'create_order', { ...common, price, tif: r.postOnly === false ? 'GTC' : 'ALO' });
      return { ref: r.clientId, status: 'resting' };
    },
    async cancel(sym, ref) {
      // An order placed outside Flume has no client id: its ref is Pacifica's own order id. Stops cancel on their own path.
      const o = last?.orders.find((x) => x.ref === ref);
      const id = o?.external ? { symbol: sym, order_id: Number(ref) } : { symbol: sym, client_order_id: ref };
      await (o?.trigger !== undefined ? post('/orders/stop/cancel', 'cancel_stop_order', id) : post('/orders/cancel', 'cancel_order', id));
    },
    async cancelAll() {
      await post('/orders/cancel_all', 'cancel_all_orders', { all_symbols: true, exclude_reduce_only: false });
      // The Kill takes the stops too: one left behind would fire on the next position in that market.
      const stops = (await refresh().catch(() => last))?.orders.filter((x) => x.trigger !== undefined) ?? [];
      await Promise.all(stops.map((x) => this.cancel(x.sym, x.ref).catch(() => {})));
    },
    // POST /positions/tpsl. `side` is the side of the orders that close the position (ask for a long), as Pacifica's
    // own SDK sends it; the docs' example shows the position's side. Either way a wrong side finds no position and is
    // refused, so it cannot place exits the wrong way round.
    async setStops(r: StopRequest) {
      const info = (await marketInfo(o.network)).get(r.sym);
      if (!info) throw new VenueError('rejected', `Pacifica does not list ${r.sym}.`);
      const amount = onStep(r.size, info.lot, 'floor');
      if (Number(amount) <= 0) throw new VenueError('rejected', `The size is below Pacifica's lot of ${info.lot} ${r.sym}.`);
      const leg = (price: number, id: string) => ({ stop_price: onStep(price, info.tick, 'round'), client_order_id: id, trigger_price_type: 'mark_price', amount });
      await post('/positions/tpsl', 'set_position_tpsl', {
        symbol: r.sym,
        side: r.side === 'buy' ? 'bid' : 'ask',
        ...(r.tp !== null ? { take_profit: leg(r.tp, r.tpId) } : {}),
        ...(r.sl !== null ? { stop_loss: leg(r.sl, r.slId) } : {}),
        ...(o.builderCode ? { builder_code: o.builderCode } : {}),
      });
    },
    async cancelStop(sym, id) {
      await post('/orders/stop/cancel', 'cancel_stop_order', { symbol: sym, client_order_id: id });
    },
    async flatten(slippageBps) {
      for (let round = 0; round < 3; round++) {
        const s = await refresh();
        const open = s.positions.filter((p) => p.size !== 0);
        if (!open.length) return;
        for (const p of open) {
          await this.place({ sym: p.sym, side: p.size > 0 ? 'sell' : 'buy', size: Math.abs(p.size), type: 'market', reduceOnly: true, slippageBps, clientId: randomUUID() }).catch(() => {});
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      if ((await refresh()).positions.some((p) => p.size !== 0)) throw new VenueError('rejected', 'Pacifica positions remain after three rounds.');
    },
    onFill(cb) {
      listeners.push(cb);
    },
    // Balance history without trades, newest first. Each amount is signed and is what the event moved into the balance
    // (read off mainnet, 2026-12-08): a withdraw is negative, a subaccount_transfer either way, and a deposit over the
    // venue's cap lands in pending_balance until a later deposit_release moves the rest in.
    async transfers(sinceMs) {
      let usd = 0;
      let cursor = '';
      for (let page = 0; page < 5; page++) { // ponytail: 500 transfer events at most; page further if an account moves money that often
        const r = await pacificaGet(o.network, `/account/balance/history?account=${o.wallet}&start_time=${sinceMs}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, true);
        const rows: any[] = Array.isArray(r?.data) ? r.data : [];
        for (const x of rows) {
          if (Number(x.created_at) >= sinceMs && TRANSFERS.has(x.event_type)) usd += Number(x.amount);
        }
        if (!r?.has_more || !r.next_cursor || Number(rows[rows.length - 1]?.created_at) < sinceMs) break;
        cursor = String(r.next_cursor);
      }
      if (!Number.isFinite(usd)) throw new VenueError('unavailable', 'Pacifica balance history is not readable.');
      return usd;
    },
  };
}

export const pacificaRead = pacificaGet;

// Venues: connect Pacifica (an agent key you create there) and Phoenix (your wallet names Flume's
// delegate as the account's trading authority). Paper servers need no keys.
import { useEffect, useState } from 'react';
import { api, ApiError, fmtUsd, shortAddr, usePoll, VENUE_NAMES, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge, Card, confirmAction, Field } from '../ui.tsx';
import { fromBase64, toBase64, useFlumeWallet } from '../wallet.ts';
import { b58 } from '../b58.ts';

type VenueRow = { venue: Venue; name: string; key: { pubkey: string; status: string; addedAt: number } | null; state?: { state: string; message: string | null } };
type Delegate = { delegate: string | null; status: string; feePayer: 'flume' | 'delegate'; delegateSol: number | null; account: boolean };
type Builder = { code: string | null; approved: boolean; maxFeeRate: string };

const STATE_TONE: Record<string, 'ok' | 'warn' | 'bad' | undefined> = { connected: 'ok', not_connected: undefined, error: 'bad', revoked: 'warn' };

export function VenuesPage() {
  const { config, account, me, bump, toast, refresh, go } = useApp();
  const live = config?.mode === 'live';
  const rows = usePoll<VenueRow[]>(me && !me.guest ? '/venues' : null, 15_000, bump);
  const stateOf = (v: Venue) => account?.venues.find((x) => x.venue === v);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Venues</h1>
        <p>Flume trades your own accounts with credentials you can revoke. It never holds your funds or your wallet&apos;s key.</p>
      </header>
      {!live && (
        <p className="notice">
          This server runs in paper mode: real books from both venues, simulated fills, a {fmtUsd(config?.paperBalanceUsd ?? 1000).replace('.00', '')} paper balance on each venue. No keys needed: open{' '}
          <button type="button" className="link-btn" onClick={() => go('/')}>
            Trade
          </button>{' '}
          or{' '}
          <button type="button" className="link-btn" onClick={() => go('/agentic')}>
            Agentic
          </button>{' '}
          and start.
        </p>
      )}
      <div className="grid-2 even">
        {(['pacifica', 'phoenix'] as Venue[]).map((v) => {
          const st = stateOf(v);
          return (
            <Card
              key={v}
              title={VENUE_NAMES[v]}
              aside={<Badge tone={STATE_TONE[st?.state ?? 'not_connected']}>{(st?.state ?? 'not_connected').replace('_', ' ')}</Badge>}
            >
              <div className="stats-strip">
                <div>
                  <span>Equity</span>
                  <b className="num">{fmtUsd(st?.equityUsd)}</b>
                </div>
                <div>
                  <span>Free margin</span>
                  <b className="num">{fmtUsd(st?.availableUsd)}</b>
                </div>
                <div>
                  <span>Positions</span>
                  <b className="num">{st?.positions.length ?? 0}</b>
                </div>
                <div>
                  <span>Open orders</span>
                  <b className="num">{st?.orders.length ?? 0}</b>
                </div>
              </div>
              {st?.message && <p className="notice bad">{st.message}</p>}
              {!live ? (
                <div className="stack">
                  <p className="muted">Paper account on {VENUE_NAMES[v]}&apos;s live book. Fills are simulated at the volume-weighted book price plus the venue&apos;s fee.</p>
                  <div className="kv-block">
                    <b>On a live server</b>
                    {v === 'pacifica' ? (
                      <ol className="steps-list">
                        <li>Deposit on Pacifica with your wallet.</li>
                        <li>Flume makes a trading key and your wallet signs one message binding it to your Pacifica account.</li>
                        <li>The agent can trade but not withdraw. Flume checks it with a signed test request, then seals it. You can revoke it on Pacifica at any time.</li>
                      </ol>
                    ) : (
                      <ol className="steps-list">
                        <li>Open and fund a Phoenix trader account with your wallet.</li>
                        <li>Your wallet signs one transaction naming Flume&apos;s delegate as the account&apos;s trading authority.</li>
                        <li>Phoenix keeps withdrawals with your wallet. Revoke any time, here or on Phoenix.</li>
                      </ol>
                    )}
                  </div>
                </div>
              ) : me?.guest || !me?.wallet ? (
                <p className="notice">Sign in with your wallet to connect {VENUE_NAMES[v]}.</p>
              ) : v === 'pacifica' ? (
                <PacificaConnect row={rows?.find((r) => r.venue === 'pacifica')} onDone={refresh} toast={toast} />
              ) : (
                <PhoenixConnect wallet={me.wallet} onDone={refresh} toast={toast} />
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function PacificaConnect({ row, onDone, toast }: { row?: VenueRow; onDone: () => void; toast: (t: string, tone?: 'ok' | 'bad' | 'warn') => void }) {
  const { me } = useApp();
  const w = useFlumeWallet();
  const [secret, setSecret] = useState('');
  const [paste, setPaste] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const builder = usePoll<Builder>('/venues/pacifica/builder', 60_000);
  // One approval at a time: a second click fetched a new message, and the first signature then failed.
  const [approving, setApproving] = useState<'no' | 'busy' | 'done'>('no');

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api('/venues/pacifica/key', { secret });
      setSecret('');
      toast('Pacifica connected.');
      onDone();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }
  /** Flume makes the agent key; the wallet signs Pacifica's bind_agent_wallet message for it. */
  async function bindAgent() {
    setBusy(true);
    try {
      const { message } = await api<{ message: string }>('/venues/pacifica/agent/message', {});
      const sig = await w.signMessage(new TextEncoder().encode(message), me!.wallet);
      await api('/venues/pacifica/agent/submit', { signature: b58(sig) });
      toast('Pacifica connected.');
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    const ok = await confirmAction({
      tone: 'danger',
      title: 'Remove the Pacifica key?',
      body: (
        <p>
          Flume forgets the agent key and can no longer trade on Pacifica for you. The key itself stays valid until you also delete it on
          Pacifica.
        </p>
      ),
      confirm: 'Remove key',
    });
    if (!ok) return;
    try {
      await api('/venues/pacifica/key', undefined, 'DELETE');
      toast('Pacifica key removed. Delete the agent key on Pacifica too.', 'warn');
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }
  async function approve() {
    setApproving('busy');
    try {
      const { message } = await api<{ message: string }>('/venues/pacifica/builder/message', {});
      const sig = await w.signMessage(new TextEncoder().encode(message), me!.wallet);
      await api('/venues/pacifica/builder/submit', { signature: b58(sig) });
      toast('Builder fee approved on Pacifica.');
      setApproving('done');
    } catch (e) {
      toast((e as Error).message, 'bad');
      setApproving('no');
    }
  }

  return (
    <div className="stack">
      <ol className="steps-list">
        <li>Deposit on Pacifica with this wallet.</li>
        <li>Press Create agent key: Flume makes a trading key and your wallet signs one message binding it to your Pacifica account.</li>
        <li>The agent can trade but not withdraw. Flume checks it with a signed test request, then seals it.</li>
      </ol>
      {row?.key && (
        <div className="kv-block">
          <div className="kv">
            <span>Agent key</span>
            <span className="num">
              {shortAddr(row.key.pubkey)} · {row.key.status}
            </span>
          </div>
          <button type="button" className="mini-btn" onClick={remove}>
            Remove key
          </button>
        </div>
      )}
      {row?.key?.status !== 'active' && (
        <>
          <button type="button" className="submit cyan" disabled={busy} onClick={bindAgent}>
            {busy ? 'Check your wallet…' : 'Create agent key'}
          </button>
          {paste ? (
            <>
              <Field label="Agent private key" error={error} hint="An agent key made at app.pacifica.fi/apikey for this wallet. Never paste your wallet's own key: Flume refuses it.">
                <input className="input num" type="password" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Base58 or [byte array]" />
              </Field>
              <button type="button" className="mini-btn" disabled={busy || !secret.trim()} onClick={save}>
                {busy ? 'Checking with Pacifica…' : 'Validate and save'}
              </button>
            </>
          ) : (
            <button type="button" className="mini-btn" onClick={() => setPaste(true)}>
              Paste a key made on Pacifica instead
            </button>
          )}
        </>
      )}
      {builder?.code && (
        <div className="kv-block">
          <p className="muted">
            Flume&apos;s fee is {(Number(builder.maxFeeRate) * 10_000).toFixed(1)} bps of each order it sends to Pacifica. Your wallet approves it once with a signed message; you can revoke it on Pacifica.
          </p>
          {builder.approved || approving === 'done' ? (
            <Badge tone="ok">Approved</Badge>
          ) : (
            <button type="button" className="mini-btn" disabled={approving === 'busy'} onClick={approve}>
              {approving === 'busy' ? 'Check your wallet…' : 'Approve with my wallet'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function PhoenixConnect({ wallet, onDone, toast }: { wallet: string; onDone: () => void; toast: (t: string, tone?: 'ok' | 'bad' | 'warn') => void }) {
  const w = useFlumeWallet();
  const [n, setN] = useState(0);
  const d = usePoll<Delegate>('/venues/phoenix/delegate', 20_000, n);
  const [busy, setBusy] = useState(false);
  useEffect(() => {}, [d]);

  async function run(revoke: boolean) {
    setBusy(true);
    try {
      const built = await api<{ transaction: string; delegate: string }>('/venues/phoenix/delegate', { revoke });
      const signed = await w.signTransaction(fromBase64(built.transaction), wallet);
      const done = await api<{ solReturned?: boolean }>('/venues/phoenix/delegate/submit', { transaction: toBase64(signed) });
      toast(
        !revoke ? `Phoenix delegation active (${shortAddr(built.delegate)}).`
        : done.solReturned === false ? "Phoenix delegation revoked. The delegate's SOL did not come back: it stays with the delegate, which Flume keeps and uses again if you delegate."
        : 'Phoenix delegation revoked.',
        done.solReturned === false ? 'bad' : undefined,
      );
      setN((x) => x + 1);
      onDone();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  const active = d?.status === 'active';
  return (
    <div className="stack">
      <ol className="steps-list">
        <li>
          Open and fund a Phoenix trader account with this wallet on{' '}
          <a href="https://phoenix.trade" target="_blank" rel="noreferrer">
            phoenix.trade
          </a>
          .
        </li>
        <li>Press Delegate trading: your wallet signs one transaction naming Flume&apos;s delegate as the account&apos;s trading authority.</li>
        <li>Phoenix keeps withdrawals with your wallet. Revoke any time, here or on Phoenix.</li>
      </ol>
      {d && !d.account && <p className="notice">No Phoenix account for this wallet yet. Open and fund it on phoenix.trade first.</p>}
      {d?.delegate && (
        <div className="kv-block">
          <div className="kv">
            <span>Delegate</span>
            <span className="num">
              {shortAddr(d.delegate)} · {d.status}
            </span>
          </div>
          <div className="kv">
            <span>Delegate SOL for fees</span>
            <span className={`num ${d.feePayer === 'delegate' && (d.delegateSol ?? 0) < 0.002 ? 'down' : ''}`}>{d.feePayer === 'flume' ? 'Flume pays the fees' : `${(d.delegateSol ?? 0).toFixed(4)} SOL`}</span>
          </div>
          {d.feePayer === 'delegate' && active && (d.delegateSol ?? 0) < 0.002 && <p className="notice warn">The delegate is low on SOL: send it 0.01 SOL so orders can land.</p>}
        </div>
      )}
      {active ? (
        <button type="button" className="mini-btn" disabled={busy} onClick={() => run(true)}>
          {busy ? 'Check your wallet…' : 'Revoke on Phoenix'}
        </button>
      ) : (
        <button type="button" className="submit cyan" disabled={busy || !d?.account} onClick={() => run(false)}>
          {busy ? 'Check your wallet…' : 'Delegate trading'}
        </button>
      )}
    </div>
  );
}

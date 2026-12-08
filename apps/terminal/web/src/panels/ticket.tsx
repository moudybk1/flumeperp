// Order ticket: market orders routed to the cheaper venue after fees (or named to one venue), and
// post-only limit orders resting on Pacifica. Below it, the account: equity per venue, today's loss.
import { useEffect, useState, type CSSProperties } from 'react';
import { api, ApiError, fmtBps, fmtPrice, fmtSize, fmtUsd, midOfSym, usePoll, VENUE_NAMES, VENUES, type OrderRecord, type Route, type Side, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { confirmAction, Explain, LevPicks, Seg, Tabs, VenueDot } from '../ui.tsx';

export function TicketPanel({ sym, side, onSide, className, hidden }: { sym: string; side: Side; onSide: (s: Side) => void; className: string; hidden?: boolean }) {
  const { markets, account, config, me, toast, refresh, go } = useApp();
  const [type, setType] = useState<'market' | 'limit'>('market');
  const [venue, setVenue] = useState<Venue | 'auto'>('auto');
  const [unit, setUnit] = useState<'usd' | 'coin'>('usd');
  const [value, setValue] = useState('100');
  const [price, setPrice] = useState('');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [lev, setLev] = useState<number | null>(null); // picked here, saved to the account a moment later

  const ref = midOfSym(markets, sym);
  const pacMid = markets?.find((m) => m.sym === sym)?.venues.find((v) => v.venue === 'pacifica')?.mid ?? null;
  useEffect(() => setPrice(''), [sym]);
  const amount = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(amount) && amount > 0;
  const usd = !valid ? 0 : unit === 'usd' ? amount : ref ? amount * ref : 0;
  // An empty price is Pacifica's mid (shown as the placeholder). A typed one that is not a number above zero (150,5 ·
  // 0 · 150.5.3) is an error: it never falls back to the mid, which would also size the order.
  const priceN = Number(price);
  const priceBad = price.trim() !== '' && !(Number.isFinite(priceN) && priceN > 0);
  const limitPx = price.trim() === '' ? pacMid || 0 : priceBad ? 0 : priceN;

  const route = usePoll<Route>(
    valid && type === 'market' ? `/route?sym=${sym}&side=${side}&${unit === 'usd' ? `usd=${amount}` : `size=${amount}`}&slippageBps=${account?.settings.slippageBps ?? 50}` : null,
    2_000,
  );
  const target: Venue | null = type === 'limit' ? 'pacifica' : venue === 'auto' ? (route?.chosen ?? null) : venue;
  const q = route?.quotes.find((x) => x.venue === target);
  const best = route?.quotes.find((x) => x.venue === route.chosen);
  const venues = account?.venues ?? [];
  const connected = venues.filter((v) => v.state === 'connected').map((v) => v.venue);
  const freeOf = (v: Venue | null) => venues.find((x) => x.venue === v)?.availableUsd ?? null;
  const freeUsd = target ? freeOf(target) : Math.max(0, ...VENUES.map((v) => freeOf(v) ?? 0));
  const saved = account?.settings.leverage ?? 3;
  const leverage = lev ?? saved;
  // One leverage for the account: saved when the slider rests, used by every order (and plan) from then on.
  useEffect(() => {
    if (lev === null) return;
    if (lev === saved) return setLev(null);
    // The answer reloads the account: a server with no venue connected pushes no account, and "Saving…" would stay.
    const t = setTimeout(() => api('/settings', { leverage: lev }).then(refresh, (e: Error) => (toast(e.message, 'bad'), setLev(null))), 350);
    return () => clearTimeout(t);
  }, [lev, saved, toast, refresh]);
  // The % slider stops where the gate would: free margin at this leverage, the max per order (less the slippage, since
  // an order is valued at its average price), and the room under the max position, gross across both venues. An order
  // against the target venue's leg closes that leg first.
  const settings = account?.settings;
  const legs = account?.positions.find((p) => p.sym === sym)?.legs ?? [];
  const gross = legs.reduce((n, l) => n + Math.abs(l.size) * (l.mark ?? l.entryPrice), 0);
  const against = legs.find((l) => l.venue === target && (side === 'buy' ? l.size < 0 : l.size > 0));
  const room = settings ? settings.maxPositionUsd - gross + (against ? 2 * Math.abs(against.size) * (against.mark ?? against.entryPrice) : 0) : Infinity;
  const maxOrder = settings ? settings.maxOrderUsd / (1 + settings.slippageBps / 10_000) : Infinity;
  const maxUsd = Math.max(0, Math.min(Math.max(0, freeUsd ?? 0) * leverage, maxOrder, room));
  const pct = maxUsd > 0 && usd > 0 ? Math.min(100, Math.round((usd / maxUsd) * 100)) : 0; // follows the size, however it was set
  const position = account?.positions.find((p) => p.sym === sym)?.net ?? 0;
  const killed = account?.killed;

  function setFromPct(p: number) {
    const u = (maxUsd * p) / 100;
    setValue(unit === 'usd' ? u.toFixed(2) : ref ? (u / ref).toPrecision(5) : '');
  }
  function switchUnit() {
    if (valid && ref) setValue(unit === 'usd' ? (amount / ref).toPrecision(5) : (amount * ref).toFixed(2));
    setUnit(unit === 'usd' ? 'coin' : 'usd');
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const size = unit === 'coin' ? amount : type === 'limit' && limitPx ? amount / limitPx : undefined;
      const body = {
        sym,
        side,
        type,
        venue: type === 'limit' ? 'pacifica' : venue,
        reduceOnly,
        ...(size !== undefined ? { size } : { notionalUsd: amount }),
        ...(type === 'limit' ? { price: limitPx, postOnly: true } : {}),
      };
      const o = await api<OrderRecord>('/orders', body);
      if (o.status === 'rejected') throw new ApiError(`${VENUE_NAMES[o.venue!]} refused the order: ${o.error}`);
      const where = VENUE_NAMES[o.venue!];
      const saved = type === 'market' && venue === 'auto' && o.route?.savedBps ? ` · ${fmtBps(o.route.savedBps, 2)} cheaper than the other venue` : '';
      toast(
        o.status === 'resting'
          ? `Limit ${side} ${fmtSize(o.size)} ${sym} at ${fmtPrice(o.price)} rests on ${where}.`
          : o.fill
            ? `${side === 'buy' ? 'Bought' : 'Sold'} ${fmtSize(o.fill.size)} ${sym} at ${fmtPrice(o.fill.price)} (${fmtUsd(o.fill.size * o.fill.price)}) on ${where}${saved}.`
            : `${side === 'buy' ? 'Buy' : 'Sell'} ${fmtUsd(o.size * (o.route?.quotes.find((x) => x.venue === o.venue)?.avgPrice ?? ref ?? 0))} sent to ${where}${saved}.`,
      );
      refresh();
    } catch (e) {
      if (e instanceof ApiError) setError(e);
      else {
        // No answer, or a proxy's 502/504, is not a refusal: the order may have reached the venue. Never invite a second one blind.
        setError(new ApiError('The server did not confirm the order, so it may have gone out. Check Open orders and Positions before you send it again.'));
        refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  const named = type === 'market' && venue !== 'auto' && q?.effectivePrice && best?.effectivePrice && best.venue !== venue;
  const extraBps = named ? (Math.abs(q!.effectivePrice! - best!.effectivePrice!) / best!.effectivePrice!) * 10_000 : 0;
  const otherComplete = route?.quotes.some((x) => x.venue !== route.chosen && x.complete);
  const fee = type === 'limit' ? usd * 1.5e-4 : q?.avgPrice ? q.fillable * q.avgPrice * (q.takerFeeBps / 10_000) : null;
  const day = account?.day;
  const lossPct = day && day.limitUsd ? Math.min(100, (day.lossUsd / day.limitUsd) * 100) : 0;
  const signedOut = config?.mode === 'live' && me !== null && !me.wallet; // live has no guests: nothing works before sign-in
  const notConnected = config?.mode === 'live' && connected.length === 0;

  return (
    <section className={`panel ${className}`} data-hidden={hidden} aria-label="Order ticket">
      <Tabs
        label="Order type"
        tabs={[
          { id: 'market', label: 'Market' },
          { id: 'limit', label: 'Limit' },
        ]}
        value={type}
        onChange={setType}
        tools={
          config && (
            <span className={`mode-chip is-${config.mode}`} title={config.mode === 'live' ? 'Orders here trade real funds on your own venue accounts' : 'Simulated fills on the venues’ real books'}>
              <i aria-hidden="true" />
              {config.mode === 'live' ? 'Mainnet · real funds' : 'Paper'}
            </span>
          )
        }
      />
      <div className="ticket">
        {killed && (
          <p className="notice bad">
            Trading is stopped (Kill: {killed.reason}). Closing orders still go out.{' '}
            <button type="button" className="link-btn" onClick={() => go('/risk')}>
              Resume on the Risk page
            </button>
          </p>
        )}
        {signedOut ? (
          <p className="notice">Sign in with your wallet first (top right), then connect Pacifica and Phoenix on the Venues page.</p>
        ) : notConnected && (
          <p className="notice">
            Connect Pacifica and Phoenix on the{' '}
            <button type="button" className="link-btn" onClick={() => go('/venues')}>
              Venues page
            </button>{' '}
            first.
          </p>
        )}
        <div className="sides" role="group" aria-label="Side">
          <button type="button" data-side="buy" aria-pressed={side === 'buy'} onClick={() => onSide('buy')} title="Buy / Long (key B)" aria-keyshortcuts="B">
            Buy / Long
          </button>
          <button type="button" data-side="sell" aria-pressed={side === 'sell'} onClick={() => onSide('sell')} title="Sell / Short (key S)" aria-keyshortcuts="S">
            Sell / Short
          </button>
        </div>

        {type === 'market' ? (
          <div>
            <Seg
              label="Venue"
              className="venue-seg"
              options={[{ id: 'auto' as const, label: 'Best price' }, ...VENUES.map((v) => ({ id: v, label: VENUE_NAMES[v] }))]}
              value={venue}
              onChange={setVenue}
            />
            <p className="hint">{venue === 'auto' ? 'Routed to the cheapest venue, fees included.' : 'Sent to this venue only: one leg of a hedge.'}</p>
          </div>
        ) : (
          <p className="hint">Limit orders rest on Pacifica, post-only (maker fee 1.5 bps).</p>
        )}

        <div className="lev">
          <div className="kv">
            <span>Leverage</span>
            <span className="num">{leverage}x</span>
          </div>
          <LevPicks value={leverage} onPick={setLev} />
          <p className="hint">{lev !== null && lev !== saved ? 'Saving…' : 'For manual orders; each plan sets its own.'}</p>
        </div>

        <div className="kvs">
          <div className="kv">
            <span>Available to trade</span>
            <span className="num">{fmtUsd(freeUsd)}</span>
          </div>
          <div className="kv">
            <span>Current position</span>
            <span className={`num ${position > 0 ? 'up' : position < 0 ? 'down' : ''}`}>
              {position === 0 ? `0 ${sym}` : `${position > 0 ? '+' : '-'}${fmtSize(Math.abs(position))} ${sym}`}
            </span>
          </div>
        </div>

        {type === 'limit' && (
          <div>
            <div className="size-box" data-invalid={error?.field === 'price' || priceBad}>
              <label htmlFor="price">Price</label>
              <input id="price" inputMode="decimal" autoComplete="off" placeholder={fmtPrice(pacMid)} value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={priceBad} aria-describedby={priceBad ? 'price-error' : undefined} />
              <button
                type="button"
                className="unit-btn"
                onClick={() => {
                  const tick = markets?.find((m) => m.sym === sym)?.venues.find((v) => v.venue === 'pacifica')?.tick;
                  setPrice(!pacMid ? '' : String(tick ? +(Math.round(pacMid / tick) * tick).toFixed(10) : +pacMid.toFixed(4))); // on Pacifica's tick
                }}
                title="Use Pacifica's mid"
              >
                Mid
              </button>
            </div>
            {priceBad && (
              <p className="error" id="price-error">
                Enter a price above zero, with a dot for decimals (150.5).
              </p>
            )}
          </div>
        )}

        <div>
          <div className="size-box" data-invalid={error?.field === 'size' || error?.field === 'notionalUsd'}>
            <label htmlFor="size">Size</label>
            <input
              id="size"
              inputMode="decimal"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <button type="button" className="unit-btn" onClick={switchUnit} title={`Enter the size in ${unit === 'usd' ? sym : 'USD'}`}>
              {unit === 'usd' ? 'USD' : sym}
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path d="M2 3.5h6L6.5 2M8 6.5H2L3.5 8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <div className="pct">
            <input type="range" min={0} max={100} step={1} value={pct} style={{ '--p': `${pct}%` } as CSSProperties} onChange={(e) => setFromPct(Number(e.target.value))} aria-label="Size as a share of buying power" />
            <output className="num">{pct}%</output>
          </div>
          <label className="check">
            <input type="checkbox" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} /> Reduce only
          </label>
        </div>

        <button type="button" className={`submit ${side}`} disabled={busy || !valid || (type === 'limit' && !(limitPx > 0)) || signedOut || (!!killed && !reduceOnly)} onClick={send}>
          {busy ? 'Sending…' : `${side === 'buy' ? 'Buy' : 'Sell'} ${sym}${type === 'limit' && limitPx > 0 ? ` · limit ${fmtPrice(limitPx)}` : ''}${config?.mode === 'live' ? ' · Mainnet' : ''}`}
        </button>
        {error && (
          <p className="error" role="alert">
            {error.message}
          </p>
        )}

        <div className="kvs">
          <div className="kv">
            <span>
              Route
              <Explain about="the route">
                <b>Best price</b> sends the order to the venue whose all-in price is lower: the average price your size fills at
                on its book, plus its taker fee. <b>Saved</b> is how much cheaper that is than the other venue, in bps (1 bps =
                0.01%).
              </Explain>
            </span>
            <span className={target ? 'accent' : ''}>
              {!valid || (type === 'market' && !route)
                ? '—'
                : type === 'limit'
                  ? 'Pacifica · post-only'
                  : !target
                    ? 'No venue fills it'
                    : named
                      ? `${VENUE_NAMES[target]} · ${fmtBps(extraBps, 2)} dearer`
                      : venue === 'auto' && otherComplete
                        ? `${VENUE_NAMES[target]} · ${fmtBps(route!.savedBps, 2)} saved`
                        : VENUE_NAMES[target]}
            </span>
          </div>
          <div className="kv">
            <span>Est. price</span>
            <span className="num">{type === 'limit' ? fmtPrice(limitPx || null) : q?.complete ? fmtPrice(q.avgPrice, 2) : '—'}</span>
          </div>
          <div className="kv">
            <span>Order value</span>
            <span className="num">{valid && ref ? fmtUsd(usd) : '—'}</span>
          </div>
          <div className="kv">
            <span>Margin at {leverage}x</span>
            <span className="num">{valid && ref ? fmtUsd(usd / leverage) : '—'}</span>
          </div>
          <div className="kv">
            <span>Fees{type === 'limit' ? ' (maker 1.5 bps)' : q ? ` (${fmtBps(q.takerFeeBps)})` : ''}</span>
            <span className="num">{fee === null || !valid ? '—' : fmtUsd(fee)}</span>
          </div>
          <div className="kv">
            <span>Slippage limit</span>
            <span className="num">{type === 'limit' ? '—' : `${account?.settings.slippageBps ?? 50} bps`}</span>
          </div>
        </div>

        {type === 'market' && (
          <div className="kvs allin" aria-label="All-in price on each venue">
            {VENUES.map((v) => {
              const x = route?.quotes.find((y) => y.venue === v);
              return (
                <div key={v} className={`kv${v === target ? ' on' : ''}`}>
                  <span>
                    <VenueDot venue={v} /> {VENUE_NAMES[v]} all-in{v === route?.chosen ? ' · best' : ''}
                  </span>
                  <span className="num">{!valid || !x ? '—' : x.complete ? fmtPrice(x.effectivePrice, 2) : 'partial'}</span>
                </div>
              );
            })}
          </div>
        )}

        <div className="acct">
          <div className="acct-head">
            <span>{config?.mode === 'live' ? 'Account' : 'Paper account'}</span>
            <b className="num">{fmtUsd(account?.equityUsd)}</b>
          </div>
          <div className="venue-rows">
            <span />
            <span className="muted">Equity</span>
            <span className="muted">Free</span>
            {venues.map((v) => (
              <div className="venue-row" key={v.venue}>
                <span>
                  <VenueDot venue={v.venue} /> {VENUE_NAMES[v.venue]}
                  {v.state !== 'connected' && <em className="muted"> · {v.state.replace('_', ' ')}</em>}
                </span>
                <span className="num">{fmtUsd(v.equityUsd)}</span>
                <span className="num dim">{fmtUsd(v.availableUsd)}</span>
              </div>
            ))}
          </div>
          <div className="kv">
            <span>Leverage · slippage</span>
            <span className="num">
              {leverage}x · {account?.settings.slippageBps ?? 50} bps
            </span>
          </div>
          <div className="loss" title="Deposits and withdrawals on a venue move this figure: a withdrawal counts as loss.">
            <div className="kv">
              <span>Today&apos;s loss (UTC)</span>
              <span className={`num ${lossPct >= 70 ? 'down' : ''}`}>
                {fmtUsd(day?.lossUsd ?? 0)} / {fmtUsd(day?.limitUsd ?? null)}
              </span>
            </div>
            <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(lossPct)} aria-label="Daily loss used">
              <i style={{ width: `${lossPct}%` }} className={lossPct >= 70 ? 'hot' : ''} />
            </div>
          </div>
          <div className="acct-links">
            <button type="button" className="link-btn" onClick={() => go('/risk')}>
              Limits
            </button>
            <button type="button" className="link-btn" onClick={() => go('/venues')}>
              Venues
            </button>
            {config?.mode === 'paper' && (
              <button
                type="button"
                className="link-btn reset-link"
                onClick={async () => {
                  const ok = await confirmAction({
                    tone: 'warn',
                    title: 'Reset paper balances?',
                    body: (
                      <p>
                        Your paper positions and orders are dropped and each venue goes back to <b>{fmtUsd(config.paperBalanceUsd)}</b>.
                      </p>
                    ),
                    confirm: 'Reset balances',
                  });
                  if (ok)
                    api('/paper/reset', {}).then(
                      () => (toast(`Paper balances reset to ${fmtUsd(config.paperBalanceUsd)} on each venue.`), refresh()),
                      (e: Error) => toast(e.message, 'bad'),
                    );
                }}
              >
                Reset paper balances
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

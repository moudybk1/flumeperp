// Order book (both venues merged, or one venue) with tick grouping, and recent trades on both venues.
import { useEffect, useState } from 'react';
import { fmtSize, fmtTime, usePoll, VENUE_NAMES, VENUES, type MarketView, type Trade, type Venue } from '../api.ts';
import { Seg, Tabs, VenueDot } from '../ui.tsx';

type Row = { price: number; size: number; total: number; venues: Venue[] };
const DEPTH = 40; // levels fetched per venue; grouping folds them


/** Price steps offered for grouping: the venues' tick and coarser multiples (SOL 0.01, ETH 0.1, BTC 1). */
const baseTick = (p: number) => (p >= 10_000 ? 1 : p >= 1_000 ? 0.1 : p >= 10 ? 0.01 : 0.0001);
const decimalsOf = (step: number) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
const steps = (t: number) => [1, 2, 5, 10, 100].map((k) => +(t * k).toFixed(decimalsOf(t)));

function side(m: MarketView, pick: 'asks' | 'bids', view: Venue | 'both', step: number): Row[] {
  const d = decimalsOf(step);
  const byPrice = new Map<string, Row>();
  for (const v of m.venues) {
    if (view !== 'both' && v.venue !== view) continue;
    for (const l of v[pick]) {
      // asks round up, bids round down, so a grouped level never looks better than the book
      const g = (pick === 'asks' ? Math.ceil(l.price / step - 1e-9) : Math.floor(l.price / step + 1e-9)) * step;
      const key = g.toFixed(d);
      const r = byPrice.get(key) ?? { price: +key, size: 0, total: 0, venues: [] };
      r.size += l.size;
      if (!r.venues.includes(v.venue)) r.venues.push(v.venue);
      byPrice.set(key, r);
    }
  }
  const rows = [...byPrice.values()].sort((a, b) => (pick === 'asks' ? a.price - b.price : b.price - a.price)).slice(0, 30);
  let total = 0;
  for (const r of rows) r.total = total += r.size;
  return rows;
}

export function BookPanel({ sym, refPrice, className, hidden }: { sym: string; refPrice: number | null; className: string; hidden?: boolean }) {
  const [tab, setTab] = useState<'book' | 'trades'>('book');
  const tick = refPrice ? baseTick(refPrice) : null;
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => setStep(null), [sym]); // a new market starts at its own tick
  const g = step ?? tick ?? 0.01;
  return (
    <section className={`panel ${className}`} data-hidden={hidden} aria-label="Order book and trades">
      <Tabs
        label="Book views"
        tabs={[
          { id: 'book', label: 'Order book' },
          { id: 'trades', label: 'Trades' },
        ]}
        value={tab}
        onChange={setTab}
        tools={
          tab === 'book' && (
            <select className="group-select num" aria-label="Group price levels" value={g} onChange={(e) => setStep(Number(e.target.value))}>
              {(tick ? steps(tick) : [g]).map((s) => (
                <option key={s} value={s}>
                  {s.toFixed(decimalsOf(s))}
                </option>
              ))}
            </select>
          )
        }
      />
      {tab === 'book' ? <Book sym={sym} step={g} tick={tick} /> : <Trades sym={sym} />}
    </section>
  );
}

function Book({ sym, step: g, tick }: { sym: string; step: number; tick: number | null }) {
  const [view, setView] = useState<Venue | 'both'>('both');
  const m = usePoll<MarketView>(`/markets/${sym}?depth=${DEPTH}`, 1_000);
  const ref = m?.venues.find((v) => v.mid !== null)?.mid ?? null;
  const d = decimalsOf(g);

  const asks = m ? side(m, 'asks', view, g) : [];
  const bids = m ? side(m, 'bids', view, g) : [];
  // Depth bars scale to the cumulative size about a dozen levels out, roughly what fits.
  const max = Math.max(asks[Math.min(asks.length, 12) - 1]?.total ?? 0, bids[Math.min(bids.length, 12) - 1]?.total ?? 0) || 1;
  const bestAsk = m ? Math.min(...m.venues.filter((v) => view === 'both' || v.venue === view).map((v) => v.bestAsk ?? Infinity)) : NaN;
  const bestBid = m ? Math.max(...m.venues.filter((v) => view === 'both' || v.venue === view).map((v) => v.bestBid ?? -Infinity)) : NaN;
  const spread = Number.isFinite(bestAsk) && Number.isFinite(bestBid) ? bestAsk - bestBid : null;
  const crossed = view === 'both' && spread !== null && spread < 0;
  const askVenue = m?.venues.find((v) => v.bestAsk === bestAsk)?.venue;
  const bidVenue = m?.venues.find((v) => v.bestBid === bestBid)?.venue;
  const stale = m?.venues.filter((v) => (view === 'both' || v.venue === view) && !v.live) ?? [];

  const row = (r: Row) => (
    <div key={r.price} className="book-row num">
      <i className="depth" style={{ width: `${Math.min(1, r.total / max) * 100}%` }} />
      <span>
        {r.price.toFixed(d)}
        {view === 'both' && (
          <span className="vdots">
            {r.venues.map((v) => (
              <VenueDot key={v} venue={v} />
            ))}
          </span>
        )}
      </span>
      <span>{fmtSize(r.size)}</span>
      <span>{fmtSize(r.total)}</span>
    </div>
  );

  return (
    <div className="book">
      <div className="book-tools">
        <Seg
          label="Book venue"
          options={[
            { id: 'both' as const, label: 'Both' },
            ...VENUES.map((v) => ({
              id: v,
              label: (
                <>
                  <VenueDot venue={v} /> {VENUE_NAMES[v]}
                </>
              ),
            })),
          ]}
          value={view}
          onChange={setView}
        />
      </div>
      <div className="book-cols">
        <span>Price</span>
        <span>Size ({sym})</span>
        <span>Total ({sym})</span>
      </div>
      {!m ? (
        <p className="empty">Loading the books…</p>
      ) : (
        <>
          <div className="book-side asks">{asks.map(row)}</div>
          <div className={`book-spread num${crossed ? ' crossed' : ''}`}>
            <span>{crossed ? 'Crossed' : 'Spread'}</span>
            <span>{spread === null ? '—' : spread.toFixed(decimalsOf(tick ?? 0.01))}</span>
            <span>{spread !== null && ref ? `${((spread / ref) * 100).toFixed(3)}%` : ''}</span>
          </div>
          {crossed && (
            // One venue bids above the other's ask: the two sides sit on different venues.
            <p className="book-cross">
              Buy {VENUE_NAMES[askVenue!]} <b className="num">{bestAsk.toFixed(decimalsOf(tick ?? 0.01))}</b> · sell {VENUE_NAMES[bidVenue!]}{' '}
              <b className="num">{bestBid.toFixed(decimalsOf(tick ?? 0.01))}</b>
            </p>
          )}
          <div className="book-side bids">{bids.map(row)}</div>
          {stale.length > 0 && <p className="book-stale">{stale.map((v) => VENUE_NAMES[v.venue]).join(' and ')} data is stale.</p>}
        </>
      )}
    </div>
  );
}

function Trades({ sym }: { sym: string }) {
  const trades = usePoll<Trade[]>(`/trades?sym=${sym}`, 2_000);
  return (
    <div className="book">
      <div className="book-cols">
        <span>Price</span>
        <span>Size ({sym})</span>
        <span>Time (UTC)</span>
      </div>
      <div className="trades">
        {!trades ? (
          <p className="empty">Loading trades…</p>
        ) : trades.length === 0 ? (
          <p className="empty">No recent trades on either venue.</p>
        ) : (
          trades.map((t, i) => (
            <div key={`${t.venue}${t.ts}${i}`} className="book-row num">
              <span className={t.side}>
                {t.price.toFixed(decimalsOf(baseTick(t.price)))}
                <span className="vdots">
                  <VenueDot venue={t.venue} />
                </span>
              </span>
              <span>{fmtSize(t.size)}</span>
              <span className="dim">{fmtTime(t.ts)}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

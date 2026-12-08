// Market header: market picker (every market on both venues, plus the funding spread), the venue the
// chart and stats follow, its mark price and five stats. The other venue's figure sits in each tooltip.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fmtBps, fmtCompactUsd, fmtFunding, fmtPct, fmtPrice, priceDecimals, VENUE_NAMES, VENUES, type MarketView, type Venue, type VenueView } from '../api.ts';
import { Chevron, Explain, Market, Seg, TokenIcon } from '../ui.tsx';

const change = (v?: VenueView) => (v?.mark && v.prevDay ? (v.mark / v.prevDay - 1) * 100 : null);
const oiUsd = (v?: VenueView) => (v?.openInterest != null && v.mark ? v.openInterest * v.mark : null);

export function MarketBar({
  sym,
  venue,
  onSym,
  onVenue,
  markets,
}: {
  sym: string;
  venue: Venue;
  onSym: (s: string) => void;
  onVenue: (v: Venue) => void;
  markets: MarketView[] | null;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener('mousedown', close);
    addEventListener('keydown', close);
    return () => {
      removeEventListener('mousedown', close);
      removeEventListener('keydown', close);
    };
  }, [open]);

  const m = markets?.find((x) => x.sym === sym);
  const v = m?.venues.find((x) => x.venue === venue);
  const other = m?.venues.find((x) => x.venue !== venue);
  const otherName = other ? VENUE_NAMES[other.venue] : '';
  const ch = change(v);

  return (
    <div className="marketbar area-market" ref={wrap}>
      <button type="button" className="picker" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        <TokenIcon sym={sym} size={26} />
        <b>{sym}-PERP</b>
        <Chevron />
      </button>
      <Seg label="Venue for chart and stats" className="venue-pick" options={VENUES.map((x) => ({ id: x, label: VENUE_NAMES[x] }))} value={venue} onChange={onVenue} />
      {/* Desktop: the price sits in the bar's row. Phones: the price and its day's move under it, the stats beside. */}
      <div className="pxline">
        <span className="lastpx num" title={`${VENUE_NAMES[venue]} mark price`}>
          {fmtPrice(v?.mark)}
        </span>
        {v?.mark && v.prevDay ? (
          <span className={`pxchange num ${ch! >= 0 ? 'up' : 'down'}`} title="Change over 24 hours">
            {`${v.mark - v.prevDay >= 0 ? '+' : '-'}${Math.abs(v.mark - v.prevDay).toFixed(priceDecimals(v.mark))} (${fmtPct(ch)})`}
          </span>
        ) : null}
      </div>
      <div className="stats">
        <Stat label="Oracle" other={`${otherName} ${fmtPrice(other?.oracle)}`}>
          {fmtPrice(v?.oracle)}
        </Stat>
        <Stat label="24h change" other={`${otherName} ${fmtPct(change(other))}`}>
          <span className={ch === null ? '' : ch >= 0 ? 'up' : 'down'}>
            {v?.mark && v.prevDay ? `${v.mark - v.prevDay >= 0 ? '+' : '-'}${Math.abs(v.mark - v.prevDay).toFixed(priceDecimals(v.mark))} / ${fmtPct(ch)}` : '—'}
          </span>
        </Stat>
        <Stat label="24h volume" other={`${otherName} ${fmtCompactUsd(other?.volume24hUsd)}`}>
          {fmtCompactUsd(v?.volume24hUsd)}
        </Stat>
        <Stat label="Open interest" other={`${otherName} ${fmtCompactUsd(oiUsd(other))}`}>
          {fmtCompactUsd(oiUsd(v))}
        </Stat>
        <Stat
          label={
            <>
              Funding<span className="stat-more"> / countdown</span>
              <Explain about="funding">
                Both venues settle funding every hour, on the hour. Positive: longs pay shorts; negative: shorts pay longs. The
                rate is per hour, and the countdown runs to the next settlement.
              </Explain>
            </>
          }
          other={`${otherName} ${fmtFunding(other?.fundingHourly)} per hour. Positive: longs pay shorts.`}
        >
          <span className={v?.fundingHourly == null ? '' : v.fundingHourly > 0 ? 'down' : 'up'}>{fmtFunding(v?.fundingHourly)}</span>{' '}
          <Countdown />
        </Stat>
      </div>

      {open && (
        <>
          {/* Phones and tablets: a sheet over a scrim, one row per market. Desktop: the full table under the picker. */}
          <div className="picker-scrim" aria-hidden="true" onClick={() => setOpen(false)} />
          <div className="picker-pop" role="dialog" aria-label="Markets">
            <div className="sheet-head">
              <b>Markets</b>
              <span className="muted">{VENUE_NAMES[venue]} prices</span>
            </div>
            <MarketsList
              markets={markets}
              venue={venue}
              selected={sym}
              onPick={(s) => {
                onSym(s);
                setOpen(false);
              }}
            />
            <div className="picker-full">
              <MarketsTable
                markets={markets}
                selected={sym}
                onPick={(s) => {
                  onSym(s);
                  setOpen(false);
                }}
              />
              <FundingSpread markets={markets} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, other, children }: { label: ReactNode; other: string; children: ReactNode }) {
  return (
    <div className="stat" title={other}>
      <span>{label}</span>
      <span className="num">{children}</span>
    </div>
  );
}

function Countdown() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);
  const left = 3_600_000 - (now % 3_600_000); // both venues settle funding on the hour
  return <span className="dim countdown">{`${String(Math.floor(left / 60_000)).padStart(2, '0')}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`}</span>;
}

/** The phone sheet's rows: market, its price and day's move on the venue the chart follows, and its funding. */
function MarketsList({ markets, venue, selected, onPick }: { markets: MarketView[] | null; venue: Venue; selected: string; onPick: (s: string) => void }) {
  if (!markets) return <p className="empty">Waiting for the venues&apos; market data…</p>;
  return (
    <ul className="mlist">
      {markets.map((m) => {
        const v = m.venues.find((x) => x.venue === venue);
        const ch = change(v);
        return (
          <li key={m.sym}>
            <button type="button" aria-pressed={m.sym === selected} onClick={() => onPick(m.sym)}>
              <TokenIcon sym={m.sym} size={28} />
              <span className="mlist-name">
                <b>{m.sym}-PERP</b>
                <small className={`num ${v?.fundingHourly == null ? '' : v.fundingHourly > 0 ? 'down' : 'up'}`}>{fmtFunding(v?.fundingHourly)} / h</small>
              </span>
              <span className="mlist-px">
                <b className="num">{fmtPrice(v?.mark)}</b>
                <small className={`num ${ch === null ? 'muted' : ch >= 0 ? 'up' : 'down'}`}>{fmtPct(ch)}</small>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Every market on both venues: bid, ask, spread, taker fee, funding, data freshness. */
function MarketsTable({ markets, selected, onPick }: { markets: MarketView[] | null; selected: string; onPick: (s: string) => void }) {
  if (!markets) return <p className="empty">Waiting for the venues&apos; market data…</p>;
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>Market</th>
          <th>Venue</th>
          <th className="r">Bid</th>
          <th className="r">Ask</th>
          <th className="r">Spread</th>
          <th className="r">Taker fee</th>
          <th className="r">Funding / h</th>
          <th className="r">Data</th>
        </tr>
      </thead>
      <tbody>
        {markets.flatMap((m) => {
          const bids = m.venues.map((x) => x.bestBid).filter((x) => x !== null);
          const asks = m.venues.map((x) => x.bestAsk).filter((x) => x !== null);
          const bestBid = bids.length > 1 ? Math.max(...bids) : null;
          const bestAsk = asks.length > 1 ? Math.min(...asks) : null;
          return m.venues.map((x, i) => (
            <tr key={m.sym + x.venue} className={i === 0 ? 'first' : ''} aria-selected={m.sym === selected} onClick={() => onPick(m.sym)}>
              <td>
                {/* The keyboard's way in: Enter or Space clicks the button, and the click reaches the row's onPick. */}
                {i === 0 && (
                  <button type="button" className="row-pick" aria-pressed={m.sym === selected}>
                    <Market sym={m.sym} strong />
                  </button>
                )}
              </td>
              <td>{VENUE_NAMES[x.venue]}</td>
              <td className={`r num${x.bestBid === bestBid ? ' best' : ''}`}>{fmtPrice(x.bestBid)}</td>
              <td className={`r num${x.bestAsk === bestAsk ? ' best' : ''}`}>{fmtPrice(x.bestAsk)}</td>
              <td className="r num">{fmtBps(x.spreadBps)}</td>
              <td className="r num">{fmtBps(x.takerFeeBps)}</td>
              <td className={`r num ${x.fundingHourly === null ? '' : x.fundingHourly > 0 ? 'pays' : 'earns'}`}>{fmtFunding(x.fundingHourly)}</td>
              <td className="r">
                {x.live ? <span className="muted">Live</span> : <span className="flume-badge flume-badge--stale">Stale</span>}
              </td>
            </tr>
          ));
        })}
      </tbody>
    </table>
  );
}

function FundingSpread({ markets }: { markets: MarketView[] | null }) {
  const rows = (markets ?? []).map((m) => m.funding).filter((f) => f !== null);
  if (!rows.length) return null;
  return (
    <>
      <table className="tbl">
        <thead>
          <tr>
            <th>Funding spread</th>
            <th>Long on</th>
            <th>Short on</th>
            <th className="r">Earns / h</th>
            <th className="r">APR</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.sym}>
              <td>
                <Market sym={f.sym} />
              </td>
              <td>{VENUE_NAMES[f.longVenue]}</td>
              <td>{VENUE_NAMES[f.shortVenue]}</td>
              <td className="r num">{fmtFunding(f.hourly)}</td>
              <td className="r num">{(f.apr * 100).toFixed(2)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pop-note">Before fees and price moves. Funding rates change every hour; a pair earns this only while the gap lasts.</p>
    </>
  );
}

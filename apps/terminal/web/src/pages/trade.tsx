// Trade: the terminal. Market header over chart and book, ticket full height on the right,
// positions and activity underneath. Mobile: Chart / Book / Trade tabs and a sticky Buy / Sell bar.
import { useEffect, useState } from 'react';
import type { Side, Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { MarketBar } from '../panels/market-bar.tsx';
import { ChartPanel } from '../panels/chart.tsx';
import { BookPanel } from '../panels/book.tsx';
import { TicketPanel } from '../panels/ticket.tsx';
import { ActivityPanel } from '../panels/activity.tsx';
import { midOfSym } from '../api.ts';

export function TradePage() {
  const { markets, config } = useApp();
  const [pick, setSym] = useState(() => new URLSearchParams(location.search).get('m')?.toUpperCase() ?? '');
  // ?m= is only a wish: a market this server does not list falls back to its first one.
  const syms = config?.markets ?? [];
  const sym = syms.includes(pick) ? pick : (syms[0] ?? '');
  const [venue, setVenue] = useState<Venue>('pacifica');
  const [side, setSide] = useState<Side>('buy');
  const [mobile, setMobile] = useState<'chart' | 'book' | 'trade'>('chart');
  useEffect(() => {
    if (!sym) return;
    document.title = `${config?.mode === 'live' ? 'Mainnet' : 'Paper'} · ${sym}-PERP | Flume`;
    history.replaceState(null, '', `${location.pathname}?m=${sym}`);
  }, [sym, config?.mode]);

  // Keys: B and S pick the ticket's side, outside fields, dialogs and the chart, and without modifiers.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"], dialog, .vela-host')) return;
      if (e.key === 'b' || e.key === 'B') setSide('buy');
      else if (e.key === 's' || e.key === 'S') setSide('sell');
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // The config (and its markets) is still loading: the panels' places, shimmering.
  if (!sym)
    return (
      <div className="workspace" aria-busy="true" aria-label="Loading the terminal">
        {['market', 'chart', 'book', 'ticket', 'bottom'].map((a) => (
          <div key={a} className={`panel area-${a} loading-panel`} />
        ))}
      </div>
    );
  return (
    <div className="workspace">
      <MarketBar sym={sym} venue={venue} onSym={setSym} onVenue={setVenue} markets={markets} />
      <div className="mtabs" role="tablist" aria-label="Terminal views">
        {(['chart', 'book', 'trade'] as const).map((t) => (
          <button key={t} type="button" role="tab" className="ptab" aria-selected={mobile === t} onClick={() => setMobile(t)}>
            {t === 'chart' ? 'Chart' : t === 'book' ? 'Book' : 'Trade'}
          </button>
        ))}
      </div>
      <ChartPanel
        className="area-chart"
        sym={sym}
        venue={venue}
        markets={syms}
        onPick={(v, s) => {
          setVenue(v);
          setSym(s);
        }}
        hidden={mobile !== 'chart'}
      />
      <BookPanel className="area-book" sym={sym} refPrice={midOfSym(markets, sym)} hidden={mobile !== 'book'} />
      <TicketPanel className="area-ticket" sym={sym} side={side} onSide={setSide} hidden={mobile !== 'trade'} />
      <ActivityPanel className="area-bottom" />
      <div className="mbar" data-hidden={mobile === 'trade'}>
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className={`submit ${s}`}
            onClick={() => {
              setSide(s);
              setMobile('trade');
              scrollTo({ top: 0 });
            }}
          >
            {s === 'buy' ? 'Buy / Long' : 'Sell / Short'}
          </button>
        ))}
      </div>
    </div>
  );
}

// Price chart: LuxAlgo's Vela workspace (Apache-2.0, https://velacharts.dev) with its drawing toolbar,
// topbar and bottom bar. Two data providers, `pacifica` and `phoenix`, read the venues' own candles
// through /api/candles; symbols are `pacifica:SOL`, `phoenix:BTC`, … and follow the market selector.
// Vela's attribution mark stays on (its NOTICE requires it).
// Vela is loaded as its own chunk (about 1.75 MB minified) so the book and ticket paint first.
import { useEffect, useRef, useState } from 'react';
import type { DataProvider, OHLCV } from '@luxalgo/vela';
import type { VelaWorkspace } from '@luxalgo/vela/workspace';
import { api, VENUE_NAMES, VENUES, type Candle, type Interval, type Venue } from '../api.ts';

type VelaCore = typeof import('@luxalgo/vela');

// Vela timeframes (minutes, D) and aliases → the intervals both venues serve.
const TF: Record<string, Interval> = {
  '1': '1m', '1m': '1m', '5': '5m', '5m': '5m', '15': '15m', '15m': '15m',
  '60': '1h', '1h': '1h', '240': '4h', '4h': '4h', D: '1d', '1D': '1d', '1d': '1d',
};
const SERVED = ['1', '5', '15', '60', '240', '1D'];

/** `down`: the venue's candles failed (a message) or came back (null). Vela keeps polling after a failure. */
function venueProvider(vela: VelaCore, venue: Venue, syms: string[], down: (message: string | null) => void): DataProvider {
  const describe = (ticker: string) => `${ticker} perpetual · ${VENUE_NAMES[venue]}`;
  return {
    async getBars(ticker, timeframe, range) {
      const interval = TF[timeframe];
      if (!interval) throw new vela.DataUnavailableError({ reason: 'timeframe', symbol: ticker, timeframe, finest: '1', default: '15' });
      let k: Candle[];
      try {
        k = await api<Candle[]>(`/candles?sym=${encodeURIComponent(ticker)}&venue=${venue}&interval=${interval}`);
      } catch (e) {
        down((e as Error).message);
        throw e;
      }
      down(null);
      // ponytail: the venues' last ~300 candles only; scrolling further back ends the history.
      const bars: OHLCV[] = k.map((b) => ({ time: b.time * 1000, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
      return range.to ? bars.filter((b) => b.time <= range.to!) : bars;
    },
    async listSymbols() {
      return syms.map((s) => ({ ticker: s, description: describe(s), type: 'crypto' }));
    },
    async getSymbolInfo(ticker) {
      return { ticker, description: describe(ticker), type: 'crypto', timezone: 'Etc/UTC', session: '24x7', timeframes: { finest: '1', default: '15', list: SERVED } };
    },
  };
}

// Flume tokens: obsidian ground, cyan accent, ok/danger candles.
const flumeTheme = (vela: VelaCore) => vela.createTheme({
  base: 'dark',
  colors: { background: '#0A0D12', text: '#A9B4C6', grid: '#141A24', border: '#1D2533', up: '#16C784', down: '#EF4444', accent: '#00D4FF' },
  font: "'Schibsted Grotesk Variable', system-ui, sans-serif",
  radius: 'sm',
  tokens: { bg: '#0A0D12', surface: '#0A0D12', 'surface-elev': '#11161F', 'surface-overlay': '#161D29', border: '#1D2533', 'border-strong': '#2A3649', 'fg-muted': '#7B879B' },
});

const parse = (symbol?: string) => {
  const [v, s] = (symbol ?? '').split(':');
  return VENUES.includes(v?.toLowerCase() as Venue) && s ? { venue: v!.toLowerCase() as Venue, sym: s.toUpperCase() } : null;
};

export function ChartPanel({
  sym,
  venue,
  markets,
  onPick,
  className,
  hidden,
}: {
  sym: string;
  venue: Venue;
  markets: string[];
  onPick: (venue: Venue, sym: string) => void;
  className: string;
  hidden?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const ws = useRef<VelaWorkspace | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const want = useRef(`${venue}:${sym}`);
  want.current = `${venue}:${sym}`;
  const [error, setError] = useState<string | null>(null);
  const [down, setDown] = useState<string | null>(null);
  // Touch screens: the chart's canvas takes every gesture, so a swipe on it would never scroll the page. A guard sits
  // over the plot until a tap; a touch anywhere outside the chart puts it back.
  const [armed, setArmed] = useState(true);
  useEffect(() => {
    if (armed) return;
    const rearm = (e: PointerEvent) => !host.current?.contains(e.target as Node) && setArmed(true);
    document.addEventListener('pointerdown', rearm);
    return () => document.removeEventListener('pointerdown', rearm);
  }, [armed]);

  useEffect(() => {
    let w: VelaWorkspace | undefined;
    let off = () => {};
    let gone = false;
    Promise.all([import('@luxalgo/vela'), import('@luxalgo/vela/workspace')]).then(([vela, { VelaWorkspace }]) => {
      if (gone) return;
      w = new VelaWorkspace(host.current!, {
        layout: false,
        symbol: want.current, // the selector may have moved while the chunk loaded
        timeframe: '15',
        live: true,
        theme: flumeTheme(vela),
        providers: Object.fromEntries(VENUES.map((v) => [v, () => venueProvider(vela, v, markets, (m) => !gone && setDown(m))])),
        timeframes: SERVED,
        topbar: { left: ['symbol', 'timeframes', 'style', 'indicators', 'undo-redo'], right: ['panels', 'screenshot', 'fullscreen'] },
        watermark: false,
        persist: false,
        symbolMenuFromKey: false,
      });
      ws.current = w;
      // Picking a venue's market in Vela's own symbol search moves the whole terminal there.
      off = w.chart.on('market:changed', ({ symbol }) => {
        const p = parse(symbol);
        if (p) pick.current(p.venue, p.sym);
      });
    }, (e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
      off();
      w?.destroy();
      ws.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once; the next effect follows the selector
  }, []);

  useEffect(() => {
    const chart = ws.current?.chart;
    const want = `${venue}:${sym}`;
    if (chart && chart.market.symbol?.toLowerCase() !== want.toLowerCase()) void chart.setMarket({ symbol: want });
  }, [sym, venue]);

  return (
    <section className={`panel ${className}`} data-hidden={hidden} aria-label={`${sym} chart, ${VENUE_NAMES[venue]}`}>
      <div className="vela-host" ref={host}>
        {error && <p className="empty">The chart did not load ({error}). Reload the page.</p>}
        {armed && (
          <button type="button" className="chart-guard" onClick={() => setArmed(false)}>
            <span>Tap to use the chart</span>
          </button>
        )}
        {down && !error && (
          <p className="notice warn chart-down" role="status" title={down}>
            {VENUE_NAMES[venue]} chart history is delayed. Prices and the book are live; retrying…
          </p>
        )}
      </div>
    </section>
  );
}

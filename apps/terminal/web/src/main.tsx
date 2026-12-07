import '@fontsource-variable/schibsted-grotesk/wght.css';
import '@fontsource-variable/azeret-mono/wght.css';
import './wallet-adapter.css';
import './styles.css';
import { StrictMode, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { FlumeLogo } from './flume-logo.tsx';
import { api, fmtUsd, shortAddr, VENUE_NAMES, type Me } from './api.ts';
import { AppProvider, useApp } from './store.tsx';
import { useFlumeWallet, walletErrors, WalletProviders } from './wallet.ts';
import { b58 } from './b58.ts';
import { TradePage } from './pages/trade.tsx';
import { AgenticPage } from './pages/agentic.tsx';
import { VenuesPage } from './pages/venues.tsx';
import { RiskPage } from './pages/risk.tsx';
import { ActivityPage } from './pages/activity.tsx';

const PAGES = [
  { path: '/', label: 'Trade', page: TradePage },
  { path: '/agentic', label: 'Agentic', page: AgenticPage },
  { path: '/venues', label: 'Venues', page: VenuesPage },
  { path: '/risk', label: 'Risk', page: RiskPage },
  { path: '/activity', label: 'Activity', page: ActivityPage },
];

function Shell() {
  const { path, go, account, config, me, markets, toasts, toast } = useApp();
  const signIn = useSignIn();
  const page = PAGES.find((p) => p.path === path) ?? PAGES[0]!;
  const Page = page.page;
  const killed = account?.killed;
  const link = (to: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(to);
  };
  const feeds = markets?.[0]?.venues.map((v) => ({ venue: v.venue, live: markets.every((m) => m.venues.find((x) => x.venue === v.venue)?.live) })) ?? [];

  async function kill() {
    if (!confirm('Kill: cancel every order and close every position on every venue?')) return;
    try {
      await api('/kill', {});
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }

  return (
    <div className={`app${page.path === '/' ? ' app-terminal' : ''}`}>
      <header className="topbar">
        <a className="topbar-logo" href="/" onClick={link('/')} aria-label="Flume, Trade">
          <FlumeLogo height={22} />
        </a>
        <nav className="topnav" aria-label="Terminal">
          {PAGES.map((p) => (
            <a key={p.path} href={p.path} onClick={link(p.path)} aria-current={p === page ? 'page' : undefined}>
              {p.label}
            </a>
          ))}
        </nav>
        <div className="topbar-right">
          <span className={`flume-badge ${config?.mode === 'live' ? 'flume-badge--live' : 'flume-badge--paper'}`} title={config?.mode === 'live' ? 'Real funds' : 'Real books from both venues, simulated fills'}>
            {config?.mode === 'live' ? 'Live' : 'Paper'}
          </span>
          <span className="topbar-equity">
            <small>Equity</small>
            <b className="num">{fmtUsd(account?.equityUsd)}</b>
          </span>
          <button type="button" className="flume-btn flume-btn--kill kill-btn" onClick={kill} disabled={!account || !!killed} title="Cancel every order and close every position on both venues">
            Kill
          </button>
          {me?.wallet ? (
            <WalletChip wallet={me.wallet} />
          ) : (
            <button type="button" className="flume-btn flume-btn--primary signin-btn" onClick={signIn.start} disabled={signIn.busy}>
              {signIn.busy ? 'Check your wallet…' : 'Sign in'}
            </button>
          )}
        </div>
      </header>

      {killed && (
        <div className="stopped-banner" role="alert">
          Trading is stopped (Kill: {killed.reason}). Resume it on the{' '}
          <a href="/risk" onClick={link('/risk')}>
            Risk page
          </a>
          .
        </div>
      )}

      <main className="main">
        <Page />
      </main>

      <footer className="statusbar">
        {feeds.map((f) => (
          <span key={f.venue} className={`feed${f.live ? ' live' : ''}`}>
            <i aria-hidden="true" />
            {VENUE_NAMES[f.venue]} {f.live ? 'live' : 'stale'}
          </span>
        ))}
        <span>{config?.mode === 'live' ? 'Live: real funds on your own venue accounts' : 'Paper trading: simulated fills on the venues’ real books'}</span>
        {me?.guest && <span>Guest account in this browser</span>}
        <span className="legal">Trading perps carries risk of loss.</span>
      </footer>

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone ?? 'ok'}`} role="status">
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function WalletChip({ wallet }: { wallet: string }) {
  const { reconnect, toast } = useApp();
  const w = useFlumeWallet();
  async function out() {
    try {
      await api('/auth/logout', {});
      await w.disconnect();
      toast('Signed out.');
      reconnect();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }
  return (
    <span className="wallet-chip">
      <span className="num">{shortAddr(wallet)}</span>
      <button type="button" className="link-btn" onClick={out}>
        Sign out
      </button>
    </span>
  );
}

/**
 * Sign In With Solana through the wallet adapter: "Sign in" opens the adapter's wallet modal; once a
 * wallet is connected, the server writes the message and the wallet signs it. No transaction, no fee.
 */
function useSignIn() {
  const { toast, setMe, reconnect } = useApp();
  const w = useFlumeWallet();
  const [busy, setBusy] = useState(false);
  const wanted = useRef(false);

  async function run() {
    wanted.current = false;
    setBusy(true);
    try {
      const address = w.address!;
      const { nonce, message } = await api<{ nonce: string; message: string }>('/auth/nonce', { address });
      const signature = await w.signMessage(new TextEncoder().encode(message));
      await api('/auth/verify', { nonce, signature: b58(signature) });
      setMe(await api<Me>('/me'));
      toast(`Signed in as ${shortAddr(address)}.`);
      reconnect();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  function fail(text: string) {
    wanted.current = false;
    toast(text, 'bad');
  }

  // A refused or failed connection (popup closed, wallet locked) would otherwise end in silence.
  useEffect(() => {
    walletErrors.listener = (e) => {
      if (wanted.current) fail(e.message || 'The wallet did not connect. Try again.');
    };
    return () => {
      walletErrors.listener = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The wallet was just chosen in the modal: continue with the signature once it connects.
  useEffect(() => {
    if (!wanted.current) return;
    if (w.connected && w.address) void run();
    else if (w.walletName && !w.ready) {
      // Chosen, but this browser does not have it: nothing would ever connect.
      fail(`${w.walletName} is not installed in this browser. Install it and reload, or choose another wallet.`);
      w.unselect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.walletName, w.connected, w.address]);

  return {
    busy: busy || (wanted.current && w.connecting),
    start: () => {
      if (w.connected && w.address) return void run();
      wanted.current = true;
      // A wallet chosen earlier that never connected: clear it, so choosing it again counts as a new choice and connects.
      if (w.walletName) w.unselect();
      w.openModal();
    },
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WalletProviders>
      <AppProvider>
        <Shell />
      </AppProvider>
    </WalletProviders>
  </StrictMode>,
);

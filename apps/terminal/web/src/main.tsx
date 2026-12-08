import '@fontsource-variable/schibsted-grotesk/wght.css';
import '@fontsource-variable/azeret-mono/wght.css';
import './wallet-adapter.css';
import './styles.css';
import { StrictMode, useEffect, useRef, useState, type MouseEvent, type ToggleEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { FlumeLogo } from './flume-logo.tsx';
import { api, fmtUsd, fmtUsdFine, shortAddr, VENUE_NAMES, type Me } from './api.ts';
import { AppProvider, useApp } from './store.tsx';
import { useFlumeWallet, walletErrors, WalletProviders } from './wallet.ts';
import { b58 } from './b58.ts';
import { Chevron, ConfirmHost, confirmAction, ErrorBoundary, KillButton, killAsk } from './ui.tsx';
import { TradePage } from './pages/trade.tsx';
import { AgenticPage } from './pages/agentic.tsx';
import { VenuesPage } from './pages/venues.tsx';
import { RiskPage } from './pages/risk.tsx';
import { ActivityPage } from './pages/activity.tsx';
import { useSaved } from './panels/activity.tsx';

const PAGES = [
  { path: '/', label: 'Trade', desc: 'Chart, order book and ticket', page: TradePage },
  { path: '/agentic', label: 'Agentic', desc: 'Strategies that trade for you', page: AgenticPage },
  { path: '/venues', label: 'Venues', desc: 'Your Pacifica and Phoenix accounts', page: VenuesPage },
  { path: '/risk', label: 'Risk', desc: 'Limits and the Kill', page: RiskPage },
  { path: '/activity', label: 'Activity', desc: 'Orders, fills and routing', page: ActivityPage },
];

function Shell() {
  const { path, go, account, config, me, markets, plans, toasts, toast, dismiss } = useApp();
  const signIn = useSignIn();
  const page = PAGES.find((p) => p.path === path) ?? PAGES[0]!;
  const Page = page.page;
  const killed = account?.killed;
  const link = (to: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(to);
  };
  // Phones and tablets: the pages live in a drawer (a modal <dialog>) opened from the menu button.
  const drawer = useRef<HTMLDialogElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const legs = account?.positions.reduce((n, p) => n + p.legs.length, 0) ?? 0;
  const openOrders = account?.venues.reduce((n, v) => n + v.orders.length, 0) ?? 0;
  const runningPlans = plans.filter((p) => p.status !== 'done').length;
  const unconnected = account?.venues.filter((v) => v.state !== 'connected').length ?? 0;
  /** A page's live state, on its menu line: plans running, trading stopped, a venue still to connect. */
  const badge = (to: string): { text: string; tone: string } | null =>
    to === '/agentic' && runningPlans ? { text: `${runningPlans} running`, tone: 'ok' }
    : to === '/risk' && killed ? { text: 'Stopped', tone: 'bad' }
    : to === '/venues' && live && unconnected ? { text: 'Connect', tone: 'warn' }
    : null;
  const feeds = markets?.[0]?.venues.map((v) => ({ venue: v.venue, live: markets.every((m) => m.venues.find((x) => x.venue === v.venue)?.live) })) ?? [];
  const live = config?.mode === 'live';
  const today = account ? account.day.equity - account.day.startEquity : 0;
  const saved = useSaved();
  useEffect(() => {
    if (page.path !== '/' && config) document.title = `${MODE_LABEL[config.mode]} · ${page.label} | Flume`; // Trade titles itself by market
  }, [page, config]);

  // The other mode runs on its own server. Paper to live is the move that can cost money: confirm it first.
  const switchUrl = config?.switchUrl;
  async function switchMode(e: MouseEvent<HTMLAnchorElement>) {
    const to = new URL(location.pathname + location.search, switchUrl!).href; // same page and market over there
    e.currentTarget.href = to;
    if (live) return; // to paper: nothing at stake, the link goes
    e.preventDefault();
    const ok = await confirmAction({
      tone: 'live',
      title: 'Switch to Mainnet?',
      body: (
        <>
          <p>
            Orders on mainnet trade <b>real funds</b> on your own Pacifica and Phoenix accounts. Flume never holds them.
          </p>
          <p>Your paper account stays here. You sign in to mainnet separately.</p>
        </>
      ),
      confirm: 'Go to Mainnet',
    });
    if (ok) location.assign(to);
  }
  // The menu lives in the top layer: put it under its button each time it opens, inside the window.
  const modeBtn = useRef<HTMLButtonElement>(null);
  function placeModeMenu(e: ToggleEvent<HTMLDivElement>) {
    const b = modeBtn.current?.getBoundingClientRect();
    if (e.newState !== 'open' || !b) return;
    const w = Math.min(280, innerWidth - 16); // the menu's CSS width: it is not laid out yet before it opens
    e.currentTarget.style.top = `${b.bottom + 6}px`;
    e.currentTarget.style.left = `${Math.min(Math.max(8, b.right - w), innerWidth - w - 8)}px`; // right-aligned to the button
  }

  const [killing, setKilling] = useState(false);
  async function kill() {
    if (!(await confirmAction(killAsk(account, plans, config?.mode)))) return;
    setKilling(true);
    try {
      await api('/kill', {});
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setKilling(false);
    }
  }

  return (
    <div className={`app${page.path === '/' ? ' app-terminal' : ''}`}>
      <header className="topbar">
        <a className="topbar-logo" href="/" onClick={link('/')} aria-label="Flume, Trade">
          <FlumeLogo height={22} className="logo-full" />
          <FlumeLogo variant="icon" height={26} className="logo-mark" />
        </a>
        <nav className="topnav" aria-label="Terminal">
          {PAGES.map((p) => (
            <a key={p.path} href={p.path} onClick={link(p.path)} aria-current={p === page ? 'page' : undefined}>
              {p.label}
            </a>
          ))}
        </nav>
        <div className="topbar-right">
          {config &&
            (switchUrl ? (
              // Paper and mainnet run on their own servers: the mode not on show here is a link to the other one.
              <span className="mode-menu">
                <button ref={modeBtn} type="button" className={`mode-btn is-${config.mode}`} popoverTarget="mode-pop" aria-label={`Trading mode: ${MODE_LABEL[config.mode]}. Switch mode`}>
                  <i aria-hidden="true" />
                  {MODE_LABEL[config.mode]}
                  <Chevron />
                </button>
                <div id="mode-pop" className="mode-pop" popover="auto" onBeforeToggle={placeModeMenu}>
                  {(['live', 'paper'] as const).map((m) => {
                    const body = (
                      <>
                        <i aria-hidden="true" />
                        <span>
                          <b>{MODE_LABEL[m]}</b>
                          <small>{MODE_NOTE[m]}</small>
                        </span>
                        {m === config.mode && <CheckIcon />}
                      </>
                    );
                    return m === config.mode ? (
                      <span key={m} className={`mode-item is-${m}`} aria-current="true">
                        {body}
                      </span>
                    ) : (
                      <a key={m} className={`mode-item is-${m}`} href={switchUrl} onClick={switchMode}>
                        {body}
                      </a>
                    );
                  })}
                </div>
              </span>
            ) : (
              <span className={`mode-pill is-${config.mode}`} title={live ? 'Mainnet: real funds on your own venue accounts' : 'Real books from both venues, simulated fills'}>
                <i aria-hidden="true" />
                {MODE_LABEL[config.mode]}
              </span>
            ))}
          {account && (
            <>
              <span className="topbar-stat">
                <small>Equity</small>
                <b className="num">{fmtUsd(account.equityUsd)}</b>
              </span>
              <span className="topbar-stat topbar-today" title="Result since 00:00 UTC: deposits, withdrawals and the price of collateral such as SOL left out">
                <small>Today</small>
                <b className={`num ${today > 0.005 ? 'up' : today < -0.005 ? 'down' : ''}`}>
                  {today > 0.005 ? '+' : today < -0.005 ? '-' : ''}
                  {fmtUsd(Math.abs(today))}
                </b>
              </span>
              {saved && saved.orders > 0 && (
                <span className="topbar-stat topbar-saved" title={`What routing to the cheaper venue saved on ${saved.orders} orders, against the other venue's all-in price`}>
                  <small>Routing saved</small>
                  <b className="num">{fmtUsdFine(saved.usd)}</b>
                </span>
              )}
              <span className="topbar-sep" aria-hidden="true" />
              <KillButton onClick={kill} disabled={!!killed || killing} />
            </>
          )}
          {me?.wallet ? (
            <WalletMenu wallet={me.wallet} />
          ) : (
            <button type="button" className={`flume-btn${live ? ' flume-btn--primary' : ''} signin-btn`} onClick={signIn.start} disabled={signIn.busy}>
              <WalletIcon />
              {signIn.busy ? 'Check your wallet…' : 'Sign in'}
            </button>
          )}
        </div>
        <button
          type="button"
          className="nav-burger"
          aria-label="Menu"
          aria-controls="nav-drawer"
          aria-expanded={drawerOpen}
          onClick={() => {
            drawer.current?.showModal();
            setDrawerOpen(true);
          }}
        >
          <MenuIcon />
        </button>
      </header>

      <dialog id="nav-drawer" ref={drawer} className="nav-drawer" aria-label="Menu" onClose={() => setDrawerOpen(false)} onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        {/* The body fills the dialog, so a click on the dialog itself can only be on the backdrop beside it. */}
        <div className="drawer-body">
          <div className="drawer-head">
            <FlumeLogo height={20} />
            <button type="button" className="drawer-close" aria-label="Close menu" onClick={() => drawer.current?.close()}>
              <CloseIcon />
            </button>
          </div>

          <section className="drawer-acct" aria-label="Account">
            <div className="drawer-who">
              <span className="drawer-avatar" aria-hidden="true">
                <WalletIcon />
              </span>
              <span>
                <b className={me?.wallet ? 'num' : undefined}>{me?.wallet ? shortAddr(me.wallet) : me?.guest ? 'Guest account' : 'Not signed in'}</b>
                <small>{live ? 'Mainnet: your own venue accounts' : 'Paper: live books, simulated fills'}</small>
              </span>
            </div>
            {account ? (
              <>
                <div className="drawer-equity">
                  <span>Equity</span>
                  <b className="num">{fmtUsd(account.equityUsd)}</b>
                  <span className={today > 0.005 ? 'up' : today < -0.005 ? 'down' : ''}>
                    <span className="num">
                      {today > 0.005 ? '+' : today < -0.005 ? '-' : ''}
                      {fmtUsd(Math.abs(today))}
                    </span>{' '}
                    today (UTC)
                  </span>
                </div>
                {saved && saved.orders > 0 && (
                  <p className="drawer-saved">
                    Routing saved <b className="num">{fmtUsdFine(saved.usd)}</b> on {saved.orders} {saved.orders === 1 ? 'order' : 'orders'}
                  </p>
                )}
                <dl className="drawer-counts">
                  <div>
                    <dt>Positions</dt>
                    <dd className="num">{legs}</dd>
                  </div>
                  <div>
                    <dt>Open orders</dt>
                    <dd className="num">{openOrders}</dd>
                  </div>
                  <div>
                    <dt>Plans running</dt>
                    <dd className="num">{runningPlans}</dd>
                  </div>
                </dl>
              </>
            ) : null}
            {/* On phones this is the only Sign in: the bar's own button gives its room to the menu. */}
            {!me?.wallet && (
              <button
                type="button"
                className="flume-btn flume-btn--primary drawer-signin"
                onClick={() => {
                  drawer.current?.close(); // the wallet's own dialog cannot open behind a modal one
                  signIn.start();
                }}
              >
                <WalletIcon />
                Sign in with your wallet
              </button>
            )}
          </section>

          <nav className="drawer-nav" aria-label="Terminal">
            <p className="drawer-label">Pages</p>
            {PAGES.map((p) => {
              const Icon = PAGE_ICON[p.path]!;
              const b = badge(p.path);
              return (
                <a
                  key={p.path}
                  href={p.path}
                  aria-current={p === page ? 'page' : undefined}
                  onClick={(e) => {
                    link(p.path)(e);
                    drawer.current?.close();
                  }}
                >
                  <span className="drawer-icon" aria-hidden="true">
                    <Icon />
                  </span>
                  <span className="drawer-text">
                    <b>{p.label}</b>
                    <small>{p.desc}</small>
                  </span>
                  {b && <span className={`drawer-badge ${b.tone}`}>{b.text}</span>}
                </a>
              );
            })}
          </nav>

          <nav className="drawer-links" aria-label="Elsewhere">
            <p className="drawer-label">Links</p>
            {[
              { href: 'https://eflume.xyz', label: 'Flume website' },
              ...(config?.venues ?? []).map((v) => ({ href: v.appUrl, label: v.name })),
              { href: 'https://github.com/moudybk1/flumeperp', label: 'Source on GitHub' },
            ].map((l) => (
              <a key={l.href} href={l.href} target="_blank" rel="noreferrer">
                {l.label}
                <ExternalIcon />
              </a>
            ))}
          </nav>

          <div className="drawer-feeds">
            {feeds.map((f) => (
              <span key={f.venue} className={`feed${f.live ? ' live' : ''}`}>
                <i aria-hidden="true" />
                {VENUE_NAMES[f.venue]} {f.live ? 'live' : 'stale'}
              </span>
            ))}
          </div>
        </div>
      </dialog>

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
        <ErrorBoundary key={page.path}>
          <Page />
        </ErrorBoundary>
      </main>

      <footer className="statusbar">
        {feeds.map((f) => (
          <span key={f.venue} className={`feed${f.live ? ' live' : ''}`}>
            <i aria-hidden="true" />
            {VENUE_NAMES[f.venue]} {f.live ? 'live' : 'stale'}
          </span>
        ))}
        <span className="sb-more">{config?.mode === 'live' ? 'Live: real funds on your own venue accounts' : 'Paper trading: simulated fills on the venues’ real books'}</span>
        {me?.guest && <span className="sb-more">Guest account in this browser</span>}
        <span className="legal">Trading perps carries risk of loss.</span>
      </footer>

      <ConfirmHost />

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone ?? 'ok'}`} role={t.tone === 'bad' ? 'alert' : 'status'}>
            <span>{t.text}</span>
            <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <CloseIcon />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The signed-in wallet: its own icon and short address, opening a menu to copy it, look it up or sign out. */
function WalletMenu({ wallet }: { wallet: string }) {
  const { reconnect, toast } = useApp();
  const w = useFlumeWallet();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const same = w.address === wallet; // the extension may be on another account than the one signed in

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  async function copy() {
    setOpen(false);
    try {
      await navigator.clipboard.writeText(wallet);
      toast('Address copied.');
    } catch {
      toast('The browser did not allow copying.', 'warn');
    }
  }
  async function out() {
    setOpen(false);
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
    <div className="wallet-menu" ref={box}>
      <button type="button" className="wallet-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title={wallet}>
        {same && w.walletIcon ? <img src={w.walletIcon} alt="" /> : <WalletIcon />}
        <span className="num">{shortAddr(wallet)}</span>
        <Chevron />
      </button>
      {open && (
        <div className="wallet-pop" role="menu">
          <div className="wallet-pop-head">
            <small>{same && w.walletName ? `Signed in with ${w.walletName}` : 'Signed in'}</small>
            <span className="num">{wallet}</span>
          </div>
          <button type="button" role="menuitem" onClick={copy}>
            <CopyIcon />
            Copy address
          </button>
          <a role="menuitem" href={`https://solscan.io/account/${wallet}`} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
            <ExternalIcon />
            View on Solscan
          </a>
          <button type="button" role="menuitem" className="danger" onClick={out}>
            <SignOutIcon />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

const MODE_LABEL = { paper: 'Paper', live: 'Mainnet' } as const;
const MODE_NOTE = { paper: 'Live books, simulated fills, no keys needed.', live: 'Real funds on your own Pacifica and Phoenix accounts.' } as const;

const icon = (d: string) => () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const CheckIcon = icon('M3.25 8.5 6.5 11.5l6.25-7');
const MenuIcon = icon('M2.75 4.25h10.5M2.75 8h10.5M2.75 11.75h10.5');
const CloseIcon = icon('M4 4l8 8M12 4l-8 8');
const PAGE_ICON: Record<string, ReturnType<typeof icon>> = {
  '/': icon('M2.75 13.25h10.5M3.5 10.75l3-3.5 2.5 2 3.5-4.5'),
  '/agentic': icon('M12.25 8a4.25 4.25 0 1 1-8.5 0 4.25 4.25 0 0 1 8.5 0zM8 1.75v2.5M8 11.75v2.5M1.75 8h2.5M11.75 8h2.5'),
  '/venues': icon('M6.75 9.25l2.5-2.5M7.25 4.75l1-1a2.47 2.47 0 0 1 3.5 3.5l-1 1M8.75 11.25l-1 1a2.47 2.47 0 0 1-3.5-3.5l1-1'),
  '/risk': icon('M8 1.75l5 1.75v4c0 3-2.1 5.4-5 6.75C5.1 12.9 3 10.5 3 7.5v-4z'),
  '/activity': icon('M5.75 4h7.5M5.75 8h7.5M5.75 12h7.5M2.75 4h.5M2.75 8h.5M2.75 12h.5'),
};
const WalletIcon = icon('M2 5.25A1.5 1.5 0 0 1 3.5 3.75h9A1.5 1.5 0 0 1 14 5.25v6.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.75zM14 7.25h-2.75a1.25 1.25 0 0 0 0 2.5H14M4 3.75l6.5-2v2');
const CopyIcon = icon('M5.75 5.75h7.5v7.5h-7.5zM10.25 5.75v-3h-7.5v7.5h3');
const ExternalIcon = icon('M9.5 2.75h3.75V6.5M13.25 2.75 7.5 8.5M11.25 9.5v3.75h-8.5v-8.5H6.5');
const SignOutIcon = icon('M6.25 2.75h-3.5v10.5h3.5M10.5 5.25 13.25 8l-2.75 2.75M13.25 8H6.5');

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

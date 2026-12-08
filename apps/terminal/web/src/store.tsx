// App-wide live state: config, markets (every second), the account and plans (pushed by the server),
// who is signed in, toasts, and navigation. Every page reads it through useApp().
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, sessionLost, VENUE_NAMES, type Account, type ApiError, type Config, type MarketView, type Me, type PlanView, type Venue } from './api.ts';

export type Toast = { id: number; text: string; tone?: 'ok' | 'bad' | 'warn' };
type App = {
  config: Config | null;
  markets: MarketView[] | null;
  account: Account | null;
  plans: PlanView[];
  me: Me | null;
  bump: number; // changes after orders and fills, so history views refetch
  path: string;
  search: string; // the query, e.g. ?new=agent: pages that keep a view in the URL read it here
  go: (to: string) => void;
  toast: (text: string, tone?: Toast['tone']) => void;
  dismiss: (id: number) => void;
  toasts: Toast[];
  refresh: () => void;
  setMe: (m: Me | null) => void;
  setAccount: (a: Account) => void;
  reconnect: () => void;
};
const Ctx = createContext<App | null>(null);
export const useApp = () => useContext(Ctx)!;

export function AppProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [markets, setMarkets] = useState<MarketView[] | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [plans, setPlans] = useState<PlanView[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [bump, setBump] = useState(0);
  const [path, setPath] = useState(location.pathname);
  const [search, setSearch] = useState(location.search);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [generation, setGeneration] = useState(0);
  const seq = useRef(0);

  const toast = useCallback((text: string, tone: Toast['tone'] = 'ok') => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    // A refusal or a failed Kill stays until it is closed: it must not vanish unread.
    if (tone !== 'bad') setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'warn' ? 9_000 : 6_000);
  }, []);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const refresh = useCallback(() => {
    api<Account>('/account').then(setAccount, () => {});
    setBump((b) => b + 1);
  }, []);
  const go = useCallback((to: string) => {
    if (to !== location.pathname + location.search) history.pushState(null, '', to);
    setPath(to.split('?')[0]!);
    setSearch(to.includes('?') ? to.slice(to.indexOf('?')) : '');
    scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const onPop = () => {
      setPath(location.pathname);
      setSearch(location.search);
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  // Who am I: a session cookie, else (paper) a guest account for this browser. While the server is down (a restart)
  // it asks again with backoff: only a 401 means there is no session.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (tries: number) => {
      try {
        const c = await api<Config>('/config');
        if (stop) return;
        setConfig(c);
        let m: Me;
        try {
          m = await api<Me>('/me');
        } catch (e) {
          if ((e as ApiError).status !== 401) throw e;
          if (c.mode === 'paper' && !stop) {
            await api('/auth/guest', {});
            m = await api<Me>('/me');
          } else m = { wallet: null, guest: false, mode: c.mode };
        }
        if (!stop) setMe(m);
      } catch {
        if (!stop) timer = setTimeout(() => void load(tries + 1), Math.min(30_000, 1_000 * 2 ** tries));
      }
    };
    void load(0);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [generation]);

  // The cookie stopped working (a paper server restart, a sign-out): what is on screen belongs to a session that is
  // gone. Clear it and ask who this is again (a new guest in paper).
  const now = useRef({ me, config });
  now.current = { me, config };
  useEffect(() => {
    sessionLost.listener = () => {
      const { me: m, config: c } = now.current;
      if (!m?.wallet && !m?.guest) return; // no session was expected
      setAccount(null);
      setPlans([]);
      setMe(null);
      setGeneration((g) => g + 1);
      toast(c?.mode === 'paper' ? 'Your session ended, so this browser is on a new guest account.' : 'Your session ended. Sign in again.', 'warn');
    };
    return () => {
      sessionLost.listener = null;
    };
  }, [toast]);

  // The stream: markets every second; with a session also account, plans, orders, fills, Kill and warnings.
  // The browser retries a dropped stream by itself, but not one answered with an error (a 502 while the server
  // restarts): that one is reopened here with backoff. Each reopen checks the session (a 401 clears the screen).
  useEffect(() => {
    if (!me) return;
    let es: EventSource;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let opens = 0;
    let marketsAt = Date.now();
    const connect = () => {
      es = new EventSource('/api/stream');
      es.onopen = () => {
        tries = 0;
        if (opens++) refresh();
      };
      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED) timer = setTimeout(connect, Math.min(30_000, 1_000 * 2 ** tries++));
      };
      es.addEventListener('markets', (e) => {
        marketsAt = Date.now();
        setMarkets(JSON.parse(e.data).markets);
      });
      es.addEventListener('account', (e) => setAccount(JSON.parse(e.data)));
      es.addEventListener('plans', (e) => setPlans(JSON.parse(e.data)));
      es.addEventListener('plan', (e) => {
        const p = JSON.parse(e.data) as PlanView;
        setPlans((list) => [p, ...list.filter((x) => x.id !== p.id)].sort((a, b) => b.id - a.id));
      });
      es.addEventListener('order', () => setBump((b) => b + 1));
      es.addEventListener('fill', () => setBump((b) => b + 1));
      es.addEventListener('warning', (e) => toast(JSON.parse(e.data).message, 'warn'));
      es.addEventListener('killed', (e) => {
        const k = JSON.parse(e.data) as { reason: string; results: { venue: Venue; ok: boolean; error?: string }[] };
        const bad = k.results.filter((r) => !r.ok);
        if (!bad.length) toast('Kill done: orders cancelled, positions closed. Trading is stopped until you resume it.', 'warn');
        for (const r of bad) toast(`Kill: ${VENUE_NAMES[r.venue]}: ${r.error}`, 'bad');
        setBump((b) => b + 1);
      });
    };
    connect();
    // Markets arrive every second: none for 5 s means the prices on screen are old, so every feed shows stale.
    const watch = setInterval(() => {
      if (Date.now() - marketsAt < 5_000) return;
      setMarkets((list) => (list?.some((m) => m.venues.some((v) => v.live)) ? list.map((m) => ({ ...m, venues: m.venues.map((v) => ({ ...v, live: false })) })) : list));
    }, 1_000);
    return () => {
      clearTimeout(timer);
      clearInterval(watch);
      es.close();
    };
  }, [me, generation, toast, refresh]);

  // After a sign-in or a sign-out: the old session's account and plans go, the stream reopens on the new cookie.
  const reconnect = useCallback(() => {
    setAccount(null);
    setPlans([]);
    setGeneration((g) => g + 1);
  }, []);

  const value = useMemo(
    () => ({ config, markets, account, plans, me, bump, path, search, go, toast, dismiss, toasts, refresh, setMe, setAccount, reconnect }),
    [config, markets, account, plans, me, bump, path, search, go, toast, dismiss, toasts, refresh, reconnect],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

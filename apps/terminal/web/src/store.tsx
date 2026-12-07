// App-wide live state: config, markets (every second), the account and plans (pushed by the server),
// who is signed in, toasts, and navigation. Every page reads it through useApp().
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, VENUE_NAMES, type Account, type Config, type MarketView, type Me, type PlanView, type Venue } from './api.ts';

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
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 9_000 : 6_000);
  }, []);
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

  // Who am I: a session cookie, else (paper) a guest account for this browser.
  useEffect(() => {
    api<Config>('/config').then(setConfig, () => {});
    api<Me>('/me').then(setMe, async () => {
      try {
        const c = await api<Config>('/config');
        if (c.mode === 'paper') {
          await api('/auth/guest', {});
          setMe(await api<Me>('/me'));
        } else setMe({ wallet: null, guest: false, mode: 'live' });
      } catch {
        setMe(null);
      }
    });
  }, [generation]);

  // The stream: markets every second; with a session also account, plans, orders, fills, Kill and warnings.
  useEffect(() => {
    if (!me) return;
    const es = new EventSource('/api/stream');
    es.addEventListener('markets', (e) => setMarkets(JSON.parse(e.data).markets));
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
    return () => es.close();
  }, [me, toast]);

  const value = useMemo(
    () => ({ config, markets, account, plans, me, bump, path, search, go, toast, toasts, refresh, setMe, setAccount, reconnect: () => setGeneration((g) => g + 1) }),
    [config, markets, account, plans, me, bump, path, search, go, toast, toasts, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

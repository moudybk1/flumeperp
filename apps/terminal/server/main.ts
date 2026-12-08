// Flume terminal server: venue feeds, the HTTP API (05-API Part A), the live stream and the web app.
// Boot order (Blueprint p.8): config, database, feeds, sessions, HTTP, restore, shutdown.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { config } from './config.ts';
import { all, db, run } from './db.ts';
import { AuthError, COOKIE, cookie, guest, identify, nonce, signOut, verifySignIn, type Identity } from './auth.ts';
import { pacificaFeed } from './venues/pacifica.ts';
import { phoenixFeed } from './venues/phoenix.ts';
import { INTERVALS, type Candle, type Interval } from './venues/feed.ts';
import { marketView, routableBooks, sizeForUsd } from './engine/markets.ts';
import { route, type Side, type Venue } from './engine/router.ts';
import { RiskError } from './engine/risk.ts';
import { createSessions, RateLimited, type Session } from './engine/session.ts';
import { plansFor, type Plans } from './engine/plans.ts';
import { live, LiveError } from './venues/live.ts';
import { VenueError } from './venues/types.ts';
import { FRAMES, llmModel, llmReady, readMarket, type Frame } from './engine/agent.ts';

const { markets: MARKETS } = config;
const feeds = [pacificaFeed(MARKETS, config.pacificaFees, config.pacificaNetwork), phoenixFeed(MARKETS)];
for (const f of feeds) f.start();
const feedOf = (v: Venue) => feeds.find((f) => f.venue === v)!;
const sessions = createSessions(feeds);
const plans = new Map<number, Plans>();
live.init(feedOf);

async function sessionFor(id: Identity): Promise<{ s: Session; p: Plans }> {
  const s = await sessions.open({ id: id.uid, wallet: id.wallet });
  let p = plans.get(id.uid);
  if (!p) plans.set(id.uid, (p = plansFor(s, feedOf)));
  return { s, p };
}
// Paper guests idle ten minutes, with nothing open, stop ticking; their next request restores them.
setInterval(() => {
  for (const uid of sessions.evict(10 * 60_000, (s) => !!plans.get(s.user.id)?.hasRunning())) {
    plans.get(uid)?.stop();
    plans.delete(uid);
  }
}, 60_000).unref();

const publicConfig = {
  mode: config.mode,
  live: config.mode === 'live',
  switchUrl: config.switchUrl,
  pacificaNetwork: config.pacificaNetwork,
  markets: MARKETS,
  venues: [
    { id: 'pacifica', name: 'Pacifica', appUrl: 'https://app.pacifica.fi' },
    { id: 'phoenix', name: 'Phoenix', appUrl: 'https://phoenix.trade' },
  ],
  caps: config.caps,
  builder: { pacifica: config.pacificaBuilderCode, pacificaFeeBps: config.pacificaBuilderFeeBps, phoenix: true },
  paperBalanceUsd: config.paperBalanceUsd,
  slippageBps: config.slippageBps,
};
// With each venue's lot: the plan wizards floor a slice to it, as the venues do, before checking the $10 minimum.
const markets = () => ({
  markets: MARKETS.map((s) => {
    const m = marketView(feeds, s);
    return { ...m, venues: m.venues.map((v) => ({ ...v, lot: feedOf(v.venue).lot(s) ?? null })) };
  }),
});
/** The agent's market read: D1, H4 and H1 summed up by the model (or the rules), cached ten minutes per market. */
const insight = (sym: string) => {
  const price = marketView(feeds, sym).venues.find((v) => v.mid !== null)?.mid;
  if (!price) throw new HttpError(503, 'unavailable', "Waiting for the venues' market data…");
  return readMarket(feeds, sym, price);
};

// Venue REST reads (candles, trades) shared by every browser for a few seconds. A failure is kept 5 s (30 s after a
// 429), so every browser's poll does not ask the venue again at once while it is refusing, and meanwhile the last
// answer that came back is served. Pacifica gives an IP 1000 credits a minute, shared with every live account's
// reads and orders on this host: a kline read costs 120 of them, a trades read 10.
const cache = new Map<string, { until: number; value: Promise<unknown>; good?: unknown }>();
function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return hit.value as Promise<T>;
  const entry: { until: number; value: Promise<unknown>; good?: unknown } = { until: Date.now() + ttlMs, value: load(), good: hit?.good };
  cache.set(key, entry);
  entry.value.then(
    (v) => (entry.good = v),
    (e: Error) => (entry.until = Date.now() + (/\b429\b/.test(e?.message ?? '') ? 30_000 : 5_000)),
  );
  return (entry.good === undefined ? entry.value : entry.value.catch(() => entry.good)) as Promise<T>;
}

/** Between the minute's kline reads the newest bar follows the live mark: the shared array grows in place. */
function followMark(k: Candle[], mark: number | null | undefined, sec: number): Candle[] {
  const last = k.at(-1);
  if (!last || !mark) return k;
  const dp = Math.max(...k.slice(-20).map((c) => (String(c.close).split('.')[1] ?? '').length)); // the venue's own price steps
  mark = Number(mark.toFixed(dp));
  const t = Math.floor(Date.now() / 1000 / sec) * sec;
  if (t > last.time) k.push({ time: t, open: last.close, high: Math.max(last.close, mark), low: Math.min(last.close, mark), close: mark, volume: 0 });
  else if (t === last.time) Object.assign(last, { high: Math.max(last.high, mark), low: Math.min(last.low, mark), close: mark });
  return k;
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────
class HttpError extends Error {
  status: number;
  code: string;
  field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}
const invalid = (message: string, field?: string) => new HttpError(400, 'invalid_request', message, field);

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    // frame-src: Solflare's web wallet (its adapter opens connect.solflare.com in an iframe when the extension is absent).
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src https://connect.solflare.com; frame-ancestors 'none'; base-uri 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'json_only', 'Send the body as JSON.');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, 'too_large', 'The request body is over 64 KB.');
    chunks.push(c as Buffer);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw invalid('The body is not a JSON object.');
}

// Validation at the boundary (05-API §A.1).
const symOf = (v: unknown) => {
  const s = typeof v === 'string' ? v.toUpperCase() : '';
  if (!MARKETS.includes(s)) throw invalid(`Market must be one of ${MARKETS.join(', ')}.`, 'sym');
  return s;
};
const sideOf = (v: unknown): Side => {
  if (v !== 'buy' && v !== 'sell') throw invalid('Side must be buy or sell.', 'side');
  return v;
};
const venueOf = (v: unknown, auto: boolean, field = 'venue'): Venue | 'auto' => {
  if ((v === undefined || v === null || v === '') && auto) return 'auto';
  if (v === 'pacifica' || v === 'phoenix' || (auto && v === 'auto')) return v;
  throw invalid(`Venue must be ${auto ? 'auto, ' : ''}pacifica or phoenix.`, field);
};
// The names people see on the forms, for error messages; a field without one keeps its API name.
const LABELS: Record<string, string> = {
  maxOrderUsd: 'Max per order', maxPositionUsd: 'Max position per market', dailyLossUsd: 'Daily loss limit', leverage: 'Leverage',
  slippageBps: 'Slippage (bps)', size: 'Size', notionalUsd: 'Order value (USD)', usd: 'Order value (USD)', price: 'Price', slices: 'Slices',
  durationMin: 'Duration (minutes)', intervalSec: 'Interval (seconds)', stopLossUsd: 'Stop loss (USD)', takeProfitUsd: 'Take profit (USD)',
  sizeUsd: 'Size per scalp (USD)', lossLimitUsd: 'Session loss limit (USD)', profitTargetUsd: 'Session target (USD)', hours: 'Session length (hours)',
};
const fmtN = (n: number) => n.toLocaleString('en-US');
function numberOf(v: unknown, field: string, min: number, max: number, fallback?: number) {
  const label = LABELS[field] ?? field;
  if (v === undefined || v === null || v === '') {
    if (fallback !== undefined) return fallback;
    throw invalid(`${label} is required.`, field);
  }
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw invalid(`${label} must be a number${typeof v === 'string' && v.includes(',') ? ', without commas' : ''}.`, field);
  if (n < min || n > max) throw invalid(`${label} must be from ${fmtN(min)} to ${fmtN(max)}.`, field);
  return n;
}
const intOf = (v: unknown, field: string, min: number, max: number, fallback?: number) => {
  const n = numberOf(v, field, min, max, fallback);
  if (!Number.isInteger(n)) throw invalid(`${LABELS[field] ?? field} must be a whole number.`, field);
  return n;
};
const slippageOf = (v: unknown, fallback?: number) => {
  if (Number(v) > 300) throw new HttpError(400, 'refused', 'Slippage above 3% is refused.', 'slippageBps');
  return v === undefined || v === null || v === '' ? fallback : numberOf(v, 'slippageBps', 1, 300);
};
const limitOf = (v: string | null) => intOf(v ?? undefined, 'limit', 1, 500, 50);
/** A plan's own leverage, 1 to 20 (the account's when not given); its orders use it, Pacifica sets it per market. */
const leverageOf = (v: unknown, s: Session) => intOf(v, 'leverage', 1, 20, s.settings().leverage);

// Rate limit for sign-in: 30 per IP per minute.
// Behind a proxy on the same machine (Caddy, deploy/) every request comes from loopback: the client is then
// the last X-Forwarded-For hop, the one that proxy wrote. Only a loopback peer is trusted with the header.
const clientIp = (req: IncomingMessage) => {
  const peer = req.socket.remoteAddress ?? '?';
  const fwd = req.headers['x-forwarded-for'];
  return /^(127\.|::1$|::ffff:127\.)/.test(peer) && typeof fwd === 'string' ? fwd.split(',').at(-1)!.trim() : peer;
};
const authHits = new Map<string, number[]>();
function authLimit(req: IncomingMessage) {
  const ip = clientIp(req);
  const now = Date.now();
  const hits = (authHits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= 30) throw new HttpError(429, 'rate_limited', 'Too many sign-in attempts. Wait a minute.');
  hits.push(now);
  authHits.set(ip, hits);
}

/**
 * The origin written into the sign-in message. Wallets refuse or warn when it is not the page's own
 * (Phantom checks the domain line), and on a dev machine localhost, 127.0.0.1 and [::1] are one server:
 * use the loopback name the browser is on. Any other configured origin is used as it is.
 */
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const signInOrigin = (req: IncomingMessage) => {
  const host = req.headers.host ?? '';
  return LOOPBACK.test(new URL(config.origin).host) && LOOPBACK.test(host) ? `http://${host}` : config.origin;
};

const tokenOf = (req: IncomingMessage) => (req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];

// ── Static web app ───────────────────────────────────────────────────────────
const WEB = resolve(import.meta.dirname, '../web');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json',
};
/**
 * index.html with /dist/main.js and main.css stamped with their build time: they are the only bundle files without a
 * hash in their name (esbuild hashes the chunks and fonts), so a deploy reaches every browser on its next page load.
 */
async function stampedIndex(html: Buffer) {
  let s = html.toString();
  for (const f of ['main.js', 'main.css']) {
    const v = await stat(join(WEB, 'dist', f)).then((st) => Math.round(st.mtimeMs).toString(36), () => null);
    if (v) s = s.replace(`/dist/${f}"`, `/dist/${f}?v=${v}"`);
  }
  return s;
}
async function serveStatic(path: string, res: ServerResponse) {
  const asset = path.startsWith('/dist/') || path === '/favicon.svg';
  const file = asset ? normalize(join(WEB, path)) : join(WEB, 'index.html'); // unknown paths: the single-page app
  if (!file.startsWith(WEB + '/')) return json(res, 404, { error: 'not_found', message: 'Not found.' });
  // Bundle files never change under one URL (hashed or stamped); source maps and the favicon are not, so they expire.
  const cacheControl = path.startsWith('/dist/') && !path.endsWith('.map') ? 'public, max-age=31536000, immutable' : asset ? 'public, max-age=300' : 'no-cache';
  try {
    const body = asset ? await readFile(file) : await stampedIndex(await readFile(file));
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': cacheControl });
    res.end(body);
  } catch {
    if (!asset) return json(res, 503, { error: 'unavailable', message: 'The web app is not built. Run npm run build:web.' });
    json(res, 404, { error: 'not_found', message: 'Not found.' });
  }
}

// ── Live stream (05-API §A.7) ────────────────────────────────────────────────
const streams = new Set<ServerResponse>();
const send = (res: ServerResponse, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
let tick = 0;
setInterval(() => {
  tick++;
  const m = streams.size ? markets() : null;
  for (const res of streams) {
    send(res, 'markets', m);
    if (tick % 20 === 0) res.write(': keep-alive\n\n');
  }
}, 1_000).unref();

// ── Routes ───────────────────────────────────────────────────────────────────
async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  const q = url.searchParams;
  const method = req.method ?? 'GET';
  const key = `${method} ${path}`;

  if (!path.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') return json(res, 405, { error: 'invalid_request', message: 'Method not allowed.' });
    return serveStatic(path, res);
  }

  // Public market data
  if (key === 'GET /api/config') return json(res, 200, publicConfig);
  if (key === 'GET /api/health') {
    const out = feeds.map((f) => ({ venue: f.venue, live: f.live(), markets: MARKETS.filter((s) => f.book(s)) }));
    return json(res, 200, { ok: out.every((f) => f.live), feeds: out });
  }
  if (key === 'GET /api/markets') return json(res, 200, markets());
  // Market data too: one model answer per market per ten minutes for everyone, so a first visit needs no session.
  if (key === 'GET /api/agent/read') return json(res, 200, await insight(symOf(q.get('sym'))));
  const one = path.match(/^\/api\/markets\/([A-Za-z]+)$/);
  if (method === 'GET' && one) return json(res, 200, marketView(feeds, symOf(one[1]), intOf(q.get('depth') ?? undefined, 'depth', 1, 50, 10)));
  if (key === 'GET /api/route') {
    const sym = symOf(q.get('sym'));
    const side = sideOf(q.get('side'));
    const slippageBps = slippageOf(q.get('slippageBps') ?? undefined, config.slippageBps)!;
    let size = q.get('size') ? numberOf(q.get('size'), 'size', 0, 1e12) : null;
    if (size === null && q.get('usd')) size = sizeForUsd(feeds, sym, numberOf(q.get('usd'), 'usd', 1, 10_000_000));
    if (size === null) throw invalid('Give size or usd.', 'usd');
    // Signed in: the venues this account can trade on now, at its own fees. Otherwise hypothetical: every venue tradable.
    const who = identify(tokenOf(req));
    const s = who && sessions.get(who.uid);
    return json(res, 200, route(sym, side, size, s ? s.books(sym) : routableBooks(feeds, sym, () => true), slippageBps));
  }
  if (key === 'GET /api/candles') {
    const sym = symOf(q.get('sym'));
    const venue = venueOf(q.get('venue'), false) as Venue;
    const interval = q.get('interval') ?? '';
    if (!(interval in INTERVALS)) throw invalid(`Interval must be one of ${Object.keys(INTERVALS).join(', ')}.`, 'interval');
    const f = feedOf(venue);
    try {
      const k = await cached(`c:${venue}:${sym}:${interval}`, 60_000, () => f.candles(sym, interval as Interval));
      return json(res, 200, followMark(k, f.live() ? f.ticker(sym)?.mark : null, INTERVALS[interval as Interval]));
    } catch (e) {
      throw new HttpError(503, 'unavailable', `${venue} did not answer (${(e as Error).message}). Try again.`);
    }
  }
  if (key === 'GET /api/trades') {
    const sym = symOf(q.get('sym'));
    const lists = await Promise.all(feeds.map((f) => cached(`t:${f.venue}:${sym}`, 5_000, () => f.trades(sym)).catch(() => [])));
    return json(res, 200, lists.flat().sort((a, b) => b.ts - a.ts).slice(0, 60));
  }

  // Sign-in
  if (key === 'POST /api/auth/nonce') {
    authLimit(req);
    const b = await readJson(req);
    return json(res, 200, nonce(b.address as string, signInOrigin(req)));
  }
  if (key === 'POST /api/auth/verify') {
    authLimit(req);
    const b = await readJson(req);
    const { user, token } = verifySignIn(b.nonce as string, b.signature as string);
    return json(res, 200, { wallet: user.wallet }, { 'Set-Cookie': cookie(token) });
  }

  const id = identify(tokenOf(req));
  if (key === 'POST /api/auth/guest') {
    // Paper only: try Flume without a wallet; the account lives with this browser's cookie.
    if (config.mode !== 'paper') throw new HttpError(403, 'live_mode', 'Sign in with your wallet to trade on this server.');
    authLimit(req);
    if (id) return json(res, 200, { wallet: id.guest ? null : id.wallet, guest: id.guest });
    const g = guest();
    return json(res, 200, { wallet: null, guest: true }, { 'Set-Cookie': cookie(g.token) });
  }

  if (key === 'GET /api/stream') {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    streams.add(res);
    send(res, 'markets', markets());
    // Before the await: a client that leaves while its session opens must not leave a stream or a subscriber behind.
    let off = () => {};
    let gone = false;
    res.on('close', () => {
      gone = true;
      streams.delete(res);
      off();
    });
    if (id) {
      const { s, p } = await sessionFor(id);
      if (gone) return;
      off = s.subscribe((e, d) => send(res, e, d));
      send(res, 'account', s.account());
      send(res, 'plans', p.list());
    }
    return;
  }

  if (!id) throw new HttpError(401, 'unauthorized', 'Sign in first.');
  const { s, p } = await sessionFor(id);

  if (key === 'POST /api/auth/logout') {
    // Only the cookie ends. The session and its plans keep running on the server, as they do after the tab closes:
    // stopping them here would leave open positions with nobody watching their stops.
    signOut(id.uid);
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  }
  if (key === 'GET /api/me') return json(res, 200, { wallet: id.guest ? null : id.wallet, guest: id.guest, mode: config.mode });
  if (key === 'GET /api/account') return json(res, 200, s.account());

  if (key === 'POST /api/orders') {
    const b = await readJson(req);
    const type = b.type ?? 'market';
    if (type !== 'market' && type !== 'limit') throw invalid('Type must be market or limit.', 'type');
    const order = await s.order({
      sym: symOf(b.sym),
      side: sideOf(b.side),
      type,
      venue: venueOf(b.venue, true),
      size: b.size === undefined ? undefined : numberOf(b.size, 'size', 0, 1e12),
      notionalUsd: b.size === undefined ? numberOf(b.notionalUsd, 'notionalUsd', 1, 1_000_000) : undefined,
      price: type === 'limit' ? numberOf(b.price, 'price', 0, 1e12) : undefined,
      postOnly: b.postOnly === undefined ? true : !!b.postOnly,
      reduceOnly: !!b.reduceOnly,
      slippageBps: slippageOf(b.slippageBps),
    });
    return json(res, 200, order);
  }
  if (key === 'GET /api/orders') return json(res, 200, s.history('orders', limitOf(q.get('limit'))));
  const cancelOrder = path.match(/^\/api\/orders\/([A-Za-z0-9-]+)\/cancel$/);
  if (method === 'POST' && cancelOrder) {
    const b = await readJson(req);
    await s.cancelOrder(venueOf(b.venue, false) as Venue, cancelOrder[1]!);
    return json(res, 200, { ok: true });
  }
  if (key === 'POST /api/positions/close') {
    const b = await readJson(req);
    const venue = b.venue === undefined || b.venue === null ? undefined : (venueOf(b.venue, false) as Venue);
    return json(res, 200, await s.close(symOf(b.sym), venue, 'manual', slippageOf(b.slippageBps)));
  }
  if (key === 'POST /api/kill') {
    await readJson(req);
    if (s.killRunning) throw new HttpError(409, 'kill_running', 'Kill already running: it is cancelling orders and closing positions now.');
    return json(res, 200, await s.kill('manual'));
  }
  if (key === 'POST /api/resume') {
    await readJson(req);
    return json(res, 200, s.resume());
  }
  if (key === 'GET /api/settings') return json(res, 200, s.settings());
  if (key === 'POST /api/settings') {
    const b = await readJson(req);
    const patch: Record<string, number> = {};
    if (b.maxOrderUsd !== undefined) patch.maxOrderUsd = numberOf(b.maxOrderUsd, 'maxOrderUsd', 1, 1e9);
    if (b.maxPositionUsd !== undefined) patch.maxPositionUsd = numberOf(b.maxPositionUsd, 'maxPositionUsd', 1, 1e9);
    if (b.dailyLossUsd !== undefined) patch.dailyLossUsd = numberOf(b.dailyLossUsd, 'dailyLossUsd', 1, 1e9);
    if (b.leverage !== undefined) patch.leverage = intOf(b.leverage, 'leverage', 1, 20);
    if (b.slippageBps !== undefined) patch.slippageBps = intOf(b.slippageBps, 'slippageBps', 1, 300);
    return json(res, 200, s.saveSettings(patch)); // clamped to the operator caps
  }
  if (key === 'GET /api/fills') return json(res, 200, s.history('fills', limitOf(q.get('limit'))));
  if (key === 'GET /api/routes') return json(res, 200, s.history('routes', limitOf(q.get('limit'))));
  if (key === 'GET /api/events') return json(res, 200, s.history('events', limitOf(q.get('limit'))));

  // Plans (05-API §A.10)
  if (key === 'GET /api/plans') return json(res, 200, p.list());
  if (key === 'POST /api/plans/twap') {
    const b = await readJson(req);
    return json(
      res,
      200,
      p.startTwap({
        sym: symOf(b.sym),
        side: sideOf(b.side),
        notionalUsd: numberOf(b.notionalUsd, 'notionalUsd', 10, 1_000_000),
        slices: intOf(b.slices, 'slices', 1, 200),
        durationMin: numberOf(b.durationMin, 'durationMin', 0, 1440),
        venue: venueOf(b.venue, true),
        slippageBps: slippageOf(b.slippageBps),
        leverage: leverageOf(b.leverage, s),
      }),
    );
  }
  if (key === 'POST /api/plans/pair') {
    const b = await readJson(req);
    const sym = symOf(b.sym);
    const funding = marketView(feeds, sym).funding;
    const longVenue = venueOf(b.longVenue ?? funding?.longVenue ?? 'pacifica', false, 'longVenue') as Venue;
    const shortVenue = venueOf(b.shortVenue ?? funding?.shortVenue ?? 'phoenix', false, 'shortVenue') as Venue;
    if (longVenue === shortVenue) throw invalid('The two legs must be on different venues.', 'shortVenue');
    return json(
      res,
      200,
      p.startPair({
        sym,
        longVenue,
        shortVenue,
        notionalUsd: numberOf(b.notionalUsd, 'notionalUsd', 10, 1_000_000),
        slices: intOf(b.slices, 'slices', 1, 50, 4),
        intervalSec: numberOf(b.intervalSec, 'intervalSec', 2, 3600, 10),
        stopLossUsd: numberOf(b.stopLossUsd, 'stopLossUsd', 0.5, 1_000_000),
        takeProfitUsd: numberOf(b.takeProfitUsd, 'takeProfitUsd', 0, 1_000_000, 0),
        leverage: leverageOf(b.leverage, s),
      }),
    );
  }
  if (key === 'POST /api/plans/agent') {
    const b = await readJson(req);
    if (b.bias !== 'long' && b.bias !== 'short') throw invalid('Bias must be long or short.', 'bias');
    if (!FRAMES.includes(b.frame as Frame)) throw invalid(`Chart must be one of ${FRAMES.join(', ')}.`, 'frame');
    const input = {
      sym: symOf(b.sym),
      bias: b.bias as 'long' | 'short',
      frame: b.frame as Frame,
      venue: venueOf(b.venue, true),
      sizeUsd: numberOf(b.sizeUsd, 'sizeUsd', 10, 1_000_000),
      lossLimitUsd: numberOf(b.lossLimitUsd, 'lossLimitUsd', 0.5, 1_000_000),
      profitTargetUsd: numberOf(b.profitTargetUsd, 'profitTargetUsd', 0, 1_000_000, 0),
      hours: numberOf(b.hours, 'hours', 0.25, 168, 24),
      leverage: leverageOf(b.leverage, s),
    };
    return json(res, 200, p.startAgent(input, await insight(input.sym).catch(() => null)));
  }
  const planCancel = path.match(/^\/api\/plans\/(\d+)\/cancel$/);
  if (method === 'POST' && planCancel) {
    await readJson(req);
    const v = p.cancel(Number(planCancel[1]));
    if (!v) throw new HttpError(404, 'not_found', 'No such plan.');
    return json(res, 200, v);
  }

  if (key === 'POST /api/paper/reset') {
    if (config.mode !== 'paper') throw new HttpError(403, 'live_mode', 'Paper reset is only on a paper server.');
    if (p.hasRunning()) throw new HttpError(409, 'plans_running', 'A plan is still running on the Agentic page. Stop it first.');
    await readJson(req);
    return json(res, 200, await s.resetPaper());
  }

  // Venue connections (live): Pacifica agent key and builder approval, Phoenix delegate.
  if (path.startsWith('/api/venues')) {
    if (key === 'GET /api/venues') return json(res, 200, live.venues(s));
    if (id.guest) throw new HttpError(401, 'unauthorized', 'Sign in with your wallet first.');
    if (key === 'GET /api/venues/pacifica/builder') return json(res, 200, await live.builderState(s));
    if (key === 'GET /api/venues/phoenix/delegate') return json(res, 200, await live.delegateState(s));
    if (config.mode !== 'live') throw new HttpError(403, 'paper_mode', 'This server runs in paper mode: no keys needed.');
    if (key === 'POST /api/venues/pacifica/key') return json(res, 200, await live.addPacificaKey(s, (await readJson(req)).secret));
    if (key === 'DELETE /api/venues/pacifica/key') {
      if (p.hasRunning()) throw new HttpError(409, 'plans_running', 'A plan is still running on the Agentic page. Stop it first.');
      return json(res, 200, await live.removePacificaKey(s));
    }
    if (key === 'POST /api/venues/pacifica/agent/message') return json(res, 200, live.agentMessage(s));
    if (key === 'POST /api/venues/pacifica/agent/submit') return json(res, 200, await live.agentSubmit(s, (await readJson(req)).signature));
    if (key === 'POST /api/venues/pacifica/builder/message') return json(res, 200, live.builderMessage(s));
    if (key === 'POST /api/venues/pacifica/builder/submit') return json(res, 200, await live.builderSubmit(s, (await readJson(req)).signature));
    if (key === 'POST /api/venues/phoenix/delegate') {
      const revoke = !!(await readJson(req)).revoke;
      if (revoke && p.hasRunning()) throw new HttpError(409, 'plans_running', 'A plan is still running on the Agentic page. Stop it first.');
      return json(res, 200, await live.delegateBuild(s, revoke));
    }
    if (key === 'POST /api/venues/phoenix/delegate/submit') return json(res, 200, await live.delegateSubmit(s, (await readJson(req)).transaction));
  }

  json(res, 404, { error: 'not_found', message: 'No such endpoint.' });
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError || e instanceof AuthError || e instanceof LiveError) {
      return json(res, e.status, { error: e.code, message: e.message, field: (e as HttpError).field });
    }
    if (e instanceof RiskError) return json(res, 400, { error: 'refused', message: e.message, field: e.field });
    if (e instanceof RateLimited) return json(res, 429, { error: 'rate_limited', message: e.message });
    // A venue's own refusal (a cancel Pacifica rejects, a rate limit) is the venue's reason, not a server fault.
    if (e instanceof VenueError) return json(res, e.code === 'rate_limited' ? 429 : e.code === 'unavailable' ? 503 : 400, { error: e.code, message: e.message });
    console.error(e);
    json(res, 500, { error: 'unexpected', message: 'Something went wrong on the server. Try again.' });
  });
});
server.listen(config.port, config.host, () =>
  console.log(`Flume ${config.mode} terminal on ${config.origin} (markets ${MARKETS.join(', ')}; agent model: ${llmReady ? llmModel : 'off, rules answer'})`),
);

// An order still `sending` was cut off by the last stop. Its fill, if it landed, is read again when the session
// connects (the fills since the last order are replayed) and marks it filled.
run("update orders set status = 'rejected', error = 'The server stopped while this order was being sent. Check the venue.' where status = 'sending'");
// One stray rejection must not take the process, and every plan's stops, down with it.
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e));

// Restore: sessions with running plans (and, live, active keys) come back without any user action.
const restore = all<{ id: number; wallet: string }>(
  `select u.id, u.wallet from users u
   where exists (select 1 from plans p where p.user_id = u.id and p.status != 'done')
      or (? and exists (select 1 from venue_keys k where k.user_id = u.id and k.status = 'active'))`,
  config.mode === 'live' ? 1 : 0,
);
for (const u of restore) void sessionFor({ uid: u.id, wallet: u.wallet, guest: u.wallet.startsWith('guest:') }).catch((e) => console.error(`restore ${u.wallet}:`, e));
if (restore.length) console.log(`Restored ${restore.length} session(s) with running plans or active keys.`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close();
    for (const s of sessions.all()) s.stop();
    db.close();
    process.exit(0);
  });
}

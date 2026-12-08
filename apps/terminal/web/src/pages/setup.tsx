// Setup wizards for the Agentic page, after Monday's: read the market, pick a side, size it and its risk, review and
// start. The shared steps live here with Agentic Trade's wizard; Delta-neutral's and TWAP's sit beside their cards.
import { useState, type ChangeEvent, type CSSProperties, type ReactNode } from 'react';
import { api, ApiError, fmtCompactUsd, fmtPrice, fmtSize, fmtUsd, usePoll, VENUE_NAMES, VENUES, type Insight, type MarketView, type PlanView, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge, Field, Seg, TokenIcon } from '../ui.tsx';

type Bias = 'long' | 'short';
type Frame = '1m' | '5m' | '15m';
type Trend = Insight['d1'];
export const TREND: Record<Trend, { label: string; tone: 'up' | 'down' | 'muted'; arrow: string }> = {
  bullish: { label: 'Bullish', tone: 'up', arrow: '↑' },
  bearish: { label: 'Bearish', tone: 'down', arrow: '↓' },
  neutral: { label: 'Neutral', tone: 'muted', arrow: '→' },
};
export const midOf = (m?: MarketView) => m?.venues.find((v) => v.mid !== null)?.mid ?? null;
const dayChange = (m?: MarketView) => {
  const v = m?.venues.find((x) => x.mark !== null && x.prevDay);
  return v ? ((v.mark! - v.prevDay!) / v.prevDay!) * 100 : null;
};
/** D1 and H4 both point this side's way (buy/long: up). */
export const withTrend = (long: boolean, read: Insight | null) => !!read && read.market !== 'mixed' && (read.market === 'bullish') === long;
export const num = (s: string) => (s.trim() === '' ? NaN : Number(s));
export const hours = (h: number) => (h < 1 ? `${Math.round(h * 60)} m` : h < 24 ? `${+h.toFixed(1)} h` : `${+(h / 24).toFixed(1)} d`);
const by = (read: Insight) => (read.source === 'model' ? 'AI read' : 'Rule read');

/** The market a wizard opens on (?m= when given), its AI read, and its live view. */
export function useSetupMarket() {
  const { config, markets } = useApp();
  const syms = config?.markets ?? ['SOL', 'BTC', 'ETH'];
  const [sym, setSym] = useState(() => {
    const asked = new URLSearchParams(location.search).get('m')?.toUpperCase();
    return asked && syms.includes(asked) ? asked : syms[0] ?? 'SOL';
  });
  const read = usePoll<Insight>(`/agent/read?sym=${sym}`, 60_000);
  const m = markets?.find((x) => x.sym === sym);
  return { syms, sym, setSym, read, m, price: midOf(m) ?? read?.price ?? null };
}

/** Starts a plan, then returns to the Agentic page with it listed. */
export function useStart(path: string, done: string) {
  const { toast, go } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  async function start(body: object) {
    setBusy(true);
    setError(null);
    try {
      await api<PlanView>(path, body);
      toast(done);
      go('/agentic');
    } catch (e) {
      setError(e as ApiError);
      setBusy(false);
    }
  }
  return { busy, error, start };
}

// ── The shared steps ─────────────────────────────────────────────────────────
/** Live with nobody signed in: live has no guests, so a plan cannot start. */
const useSignedOut = () => {
  const { config, me } = useApp();
  return config?.mode === 'live' && me !== null && !me.wallet;
};

export function Wizard({ title, steps, current, reachable, onStep, children }: { title: string; steps: string[]; current: number; reachable: number; onStep: (i: number) => void; children: ReactNode }) {
  const { go } = useApp();
  const signedOut = useSignedOut();
  return (
    <div className="wizard">
      <nav className="wizard-steps" aria-label={`${title} steps`}>
        <p className="field-label">{title}</p>
        <ol>
          {steps.map((label, i) => (
            <li key={label}>
              <button type="button" disabled={i > reachable} aria-current={i === current ? 'step' : undefined} data-done={i < current || undefined} onClick={() => onStep(i)}>
                <span className="num">{i < current ? '✓' : i + 1}</span>
                <span>{label}</span>
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="link-btn" onClick={() => go('/agentic')}>
          ← All strategies
        </button>
      </nav>
      <div className="wizard-body">
        {signedOut && <p className="notice">Sign in with your wallet first (top right): a plan trades your own venue accounts.</p>}
        {children}
      </div>
    </div>
  );
}

export const Heading = ({ title, children }: { title: string; children: ReactNode }) => (
  <header className="setup-head">
    <h1>{title}</h1>
    <p>{children}</p>
  </header>
);

/** Step one of every wizard: a market and its read, plus anything the strategy adds (funding for a pair). */
export function MarketStep({ s, intro, children, next, meaning }: { s: ReturnType<typeof useSetupMarket>; intro: ReactNode; children?: ReactNode; next: () => void; meaning?: (read: Insight) => string }) {
  return (
    <>
      <Heading title="Market Read">{intro}</Heading>
      <div className="mtiles" role="radiogroup" aria-label="Market">
        {s.syms.map((sym) => (
          <MarketTile key={sym} sym={sym} on={sym === s.sym} onPick={() => s.setSym(sym)} />
        ))}
      </div>
      <ReadPanel sym={s.sym} read={s.read} price={s.price} meaning={meaning} />
      {children}
      <div className="wizard-next">
        <button type="button" className="submit cyan narrow" onClick={next}>
          Continue with {s.sym}
        </button>
      </div>
    </>
  );
}

/** Settings on the left, the pre-trade summary on the right, Review under it. */
export function SettingsStep(p: { title: string; intro: ReactNode; aside: ReactNode; s: ReturnType<typeof useSetupMarket>; onMarket: () => void; settings: ReactNode; summary: ReactNode; note: ReactNode; ok: boolean; onReview: () => void }) {
  return (
    <>
      <Heading title={p.title}>{p.intro}</Heading>
      <div className="setup-grid">
        <section className="card">
          <div className="card-head">
            <h2>Settings</h2>
            {p.aside}
          </div>
          <div className="stack">
            <div className="setup-market">
              <b>{p.s.sym}</b>
              <span className="num">{fmtPrice(p.s.price)}</span>
              <DayChange m={p.s.m} />
              <button type="button" className="link-btn" onClick={p.onMarket}>
                Change
              </button>
            </div>
            {p.settings}
          </div>
        </section>
        <section className="card setup-summary">
          <div className="card-head">
            <h2>Pre-Trade Summary</h2>
            <span className="muted">{p.s.sym}</span>
          </div>
          <dl className="summary">{p.summary}</dl>
          <p className="summary-note">{p.note}</p>
          <button type="button" className="submit cyan" disabled={!p.ok} onClick={p.onReview}>
            Review
          </button>
        </section>
      </div>
    </>
  );
}

export function ReviewStep({ intro, rows, run, label, onStart, onEdit }: { intro: ReactNode; rows: [string, ReactNode][]; run: ReturnType<typeof useStart>; label: string; onStart: () => void; onEdit: () => void }) {
  const { account } = useApp();
  const signedOut = useSignedOut();
  return (
    <>
      <Heading title="Review and Start">{intro}</Heading>
      <dl className="review-grid">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
      </dl>
      {account?.killed && <p className="notice bad">Trading is stopped (Kill). Resume it on the Risk page first.</p>}
      {run.error && (
        <p className="error" role="alert">
          {run.error.message}
        </p>
      )}
      <div className="review-actions">
        <button type="button" className="submit cyan narrow" disabled={run.busy || signedOut || !!account?.killed} onClick={onStart}>
          {run.busy ? 'Starting…' : label}
        </button>
        <button type="button" className="mini-btn" disabled={run.busy} onClick={onEdit}>
          Edit
        </button>
      </div>
    </>
  );
}

/** Two big choices (long or short, buy or sell, which venue is long); picking one moves on. */
export function ChoiceCards<T extends string>({ options, value, onPick }: { options: { id: T; tone: 'long' | 'short'; icon?: string; title: string; text: ReactNode; tag?: ReactNode }[]; value: T | null; onPick: (id: T) => void }) {
  return (
    <div className="dir-cards">
      {options.map((o) => (
        <button key={o.id} type="button" className={`dir-card ${o.tone}`} aria-pressed={value === o.id} onClick={() => onPick(o.id)}>
          <span className="dir-icon" aria-hidden="true">
            {o.icon ?? (o.tone === 'long' ? '↗' : '↘')}
          </span>
          <b>{o.title}</b>
          <span>{o.text}</span>
          {o.tag}
        </button>
      ))}
    </div>
  );
}

/** The read again where the side is picked, with its headline and the AI's sentences. */
export function ReadNote({ sym, read, title = 'Market read', headline }: { sym: string; read: Insight | null; title?: string; headline?: ReactNode }) {
  if (!read || read.sym !== sym) return <p className="ai-rec muted">Reading {sym}…</p>;
  return (
    <section className="ai-rec" aria-label={title}>
      <div>
        <span className="field-label">{title}</span>
        <span className="muted">{by(read)}</span>
      </div>
      <b>{headline ?? (read.market === 'mixed' ? `${sym} is mixed: D1 and H4 disagree.` : `${sym} is ${read.market} on D1 and H4${read.aligned ? ', and H1 agrees' : ''}.`)}</b>
      <p>{read.summary}</p>
    </section>
  );
}

/** Smart money's open perp positions, by Nansen: context, shown when the server has a key. */
export function SmartMoneyNote({ sm }: { sm: Insight['smartMoney'] }) {
  if (!sm) return null;
  const long = (sm.longsUsd / (sm.longsUsd + sm.shortsUsd || 1)) * 100;
  const t: Trend = sm.lean === 'long' ? 'bullish' : sm.lean === 'short' ? 'bearish' : 'neutral';
  return (
    <section className="smnote" aria-label="Smart Money by Nansen">
      <div className="smhead">
        <b>Smart Money</b>
        <span className="muted">by Nansen</span>
        <span className={`trend ${t}`}>
          <TrendIcon t={t} />
          <span className="trend-label">{sm.lean === 'balanced' ? 'Balanced' : `Leans ${sm.lean}`}</span>
        </span>
      </div>
      <span className="smbar" role="img" aria-label={`${Math.round(long)}% of smart money's open notional is long`}>
        <i style={{ width: `${long}%` }} />
      </span>
      <div className="smfig num">
        <span className="up" title={`${sm.longs} accounts net long`}>{fmtCompactUsd(sm.longsUsd)} long</span>
        <span className="muted" title="Smart money's market buys minus its market sells over 24 hours">
          24 h net {sm.net24hUsd >= 0 ? 'bought' : 'sold'} {fmtCompactUsd(Math.abs(sm.net24hUsd))}
        </span>
        <span className="down" title={`${sm.shorts} accounts net short`}>{fmtCompactUsd(sm.shortsUsd)} short</span>
      </div>
    </section>
  );
}

export const Line = ({ k, v, tone }: { k: string; v: ReactNode; tone?: 'up' | 'down' }) => (
  <>
    <dt>{k}</dt>
    <dd className={`num ${tone ?? ''}`}>{v}</dd>
  </>
);

/** A USD field with quick picks as shares of a base amount; the pick matching the field is pressed. */
export function MoneyField({ label, value, onChange, base, shares, shareLabel, error, hint, off }: {
  label: string; value: string; onChange: (s: string) => void; base: number | null; shares: number[]; shareLabel: string; error?: string | null; hint?: ReactNode; off?: boolean;
}) {
  const amount = (f: number) => (base ? Math.floor(base * f * 100) / 100 : NaN);
  const n = num(value);
  // No base (no equity yet, no size typed): a share of it is nothing, so those picks are off.
  const opts = [...(off ? [{ id: 'off', label: 'Off' }] : []), ...shares.map((f) => ({ id: String(f), label: `${+(f * 100).toFixed(1)}%`, disabled: !base }))];
  const pressed = off && !(n > 0) ? 'off' : (shares.find((f) => amount(f) === n)?.toString() ?? '');
  return (
    <Field label={label} error={error} hint={hint}>
      <div className="input-row">
        <input className="input num" inputMode="decimal" placeholder={off ? 'Off' : undefined} value={value} onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)} />
        <Seg label={shareLabel} options={opts} value={pressed} onChange={(id) => onChange(id === 'off' ? '' : String(amount(Number(id))))} />
      </div>
    </Field>
  );
}

/** A row of fixed choices with a label and a note under it. */
export function Choice<T extends string>({ label, note, options, value, onChange, className = 'full' }: { label: string; note?: ReactNode; options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <Seg label={label} className={className} options={options} value={value} onChange={onChange} />
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

/** A plan's own leverage, 1 to 20x: every order the plan sends uses it, whatever manual orders use. */
export function LeverageField({ value, onChange, note }: { value: number; onChange: (n: number) => void; note?: ReactNode }) {
  return (
    <div className="field lev">
      <span className="field-label">Leverage</span>
      <div className="pct">
        <input
          type="range"
          min={1}
          max={20}
          step={1}
          value={value}
          style={{ '--p': `${((value - 1) / 19) * 100}%` } as CSSProperties}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label="Leverage"
          aria-valuetext={`${value}x`}
        />
        <output className="num">{value}x</output>
      </div>
      <div className="lev-picks" role="group" aria-label="Leverage presets">
        {[1, 2, 3, 5, 10, 20].map((n) => (
          <button key={n} type="button" aria-pressed={n === value} onClick={() => onChange(n)}>
            {n}x
          </button>
        ))}
      </div>
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

/** The leverage a new plan starts at (the account's), and the free margin on the emptiest venue it may use. */
export function usePlanLeverage() {
  const { account } = useApp();
  const [lev, setLev] = useState(() => account?.settings.leverage ?? 3);
  const free = (venues?: Venue[]) => {
    const vs = account?.venues.filter((v) => v.state === 'connected' && (!venues || venues.includes(v.venue))) ?? [];
    return vs.length ? Math.max(0, Math.min(...vs.map((v) => v.availableUsd ?? 0))) : null;
  };
  /** A problem when `marginUsd` is more than `freeUsd`, else null. */
  const short = (marginUsd: number, freeUsd: number | null) =>
    freeUsd !== null && Number.isFinite(marginUsd) && marginUsd > freeUsd ? `Needs about ${fmtUsd(marginUsd)} of margin at ${lev}x; ${fmtUsd(freeUsd)} is free. Raise the leverage or lower the size.` : null;
  return { lev, setLev, free, short };
}

/** What the server checks a plan's orders against, read ahead so the wizard says so before Review. */
export function usePlanLimits(sym: string, m?: MarketView) {
  const { account } = useApp();
  const s = account?.settings;
  const pos = account?.positions.find((p) => p.sym === sym);
  const price = midOf(m);
  return {
    /** The max per order, less the slippage: an order is valued at its average price, which can pass the mid by that much. */
    maxOrder: s ? s.maxOrderUsd / (1 + s.slippageBps / 10_000) : null,
    /** USD left under the max position per market, gross across both venues at mark. */
    room: s ? Math.max(0, s.maxPositionUsd - (pos ? pos.gross * (pos.mark ?? price ?? 0) : 0)) : null,
    maxPosition: s?.maxPositionUsd ?? null,
    /** `usd` floored to the coarser lot of `venues`, as the venues floor each order before their $10 minimum. */
    onLot: (usd: number, venues: readonly Venue[]) => {
      const lot = Math.max(0, ...venues.map((v) => m?.venues.find((x) => x.venue === v)?.lot ?? 0));
      return lot > 0 && price ? Math.floor(usd / price / lot + 1e-9) * lot * price : usd;
    },
  };
}
/** "$12.00" or "$12.00 ($6.50 on the venue's lot)" when the lot takes some off. */
export const onLotText = (usd: number, lotted: number) => (lotted < usd - 0.005 ? `${fmtUsd(usd)} (${fmtUsd(lotted)} on the venue's lot)` : fmtUsd(usd));

export const venueOptions = (each: string) => [{ id: 'auto' as const, label: `Best price per ${each}` }, ...VENUES.map((v) => ({ id: v, label: `${VENUE_NAMES[v]} only` }))];

function DayChange({ m }: { m?: MarketView }) {
  const c = dayChange(m);
  return c === null ? null : <span className={`num ${c >= 0 ? 'up' : 'down'}`}>{`${c >= 0 ? '+' : ''}${c.toFixed(2)}% 24h`}</span>;
}

// ── Agentic Trade ────────────────────────────────────────────────────────────
const AGENT_STEPS = ['Market', 'Direction', 'Size and Risk', 'Review'];
const SESSIONS = [4, 12, 24, 72, 168];
const FRAME_MIN: Record<Frame, number> = { '1m': 1, '5m': 5, '15m': 15 };

export function AgentSetup() {
  const { account } = useApp();
  const s = useSetupMarket();
  const { sym, read, m, price } = s;
  const [bias, setBias] = useState<Bias | null>(null);
  const [frame, setFrame] = useState<Frame>('15m');
  const [session, setSession] = useState('24');
  const [venue, setVenue] = useState<Venue | 'auto'>('auto');
  const [size, setSize] = useState('100');
  const [loss, setLoss] = useState('20');
  const [target, setTarget] = useState('');
  const [step, setStep] = useState(0);
  const run = useStart('/plans/agent', `Agent started: ${bias} bias on ${sym}. It trades on its own from here.`);

  const sizeN = num(size);
  const lossN = num(loss);
  const targetN = target.trim() === '' ? 0 : num(target);
  const maxOrder = account?.settings.maxOrderUsd ?? null;
  const lim = usePlanLimits(sym, m);
  const lotted = lim.onLot(sizeN, venue === 'auto' ? VENUES : [venue]);
  const { lev, setLev, free, short } = usePlanLeverage();
  // One scalp at a time: its margin must fit on the venue it may trade on (either one, routed).
  const freeUsd = venue === 'auto' ? Math.max(free(['pacifica']) ?? 0, free(['phoenix']) ?? 0) : free([venue]);
  const problems = {
    size: !(sizeN >= 10)
      ? 'At least $10 a scalp.'
      : lotted < 10 ? `${onLotText(sizeN, lotted)} a scalp is under the venues' $10 minimum order. Raise it.`
      : lim.maxOrder !== null && sizeN > lim.maxOrder ? `Too close to your max order of ${fmtUsd(maxOrder)} on the Risk page: with slippage the agent's orders would be refused. Keep it under ${fmtUsd(lim.maxOrder)}.`
      : lim.room !== null && sizeN > lim.room ? `Your max position of ${fmtUsd(lim.maxPosition)} in ${sym} on the Risk page leaves ${fmtUsd(lim.room)}: the agent's orders would be refused.`
      : short(sizeN / lev, freeUsd),
    loss: !(lossN >= 0.5) ? 'At least $0.50.' : null,
    target: !(targetN >= 0) ? 'Zero or more; empty is off.' : null,
  };
  const ok = !problems.size && !problems.loss && !problems.target;
  const reachable = !bias ? 1 : !ok ? 2 : 3;
  const current = Math.min(step, reachable);
  const taker = Math.max(0, ...(m?.venues.map((v) => v.takerFeeBps ?? 0) ?? [0]));
  const governor = read?.source === 'model' ? 'AI, every 15 min' : 'Rules, every 15 min';
  const match = !!bias && withTrend(bias === 'long', read);
  const trigger = !bias ? '—' : match ? `${frame}, follows the trend` : `${frame}, waits for D1 and H4`;
  const want = bias === 'long' ? 'up' : 'down';

  return (
    <Wizard title="Agentic Trade" steps={AGENT_STEPS} current={current} reachable={reachable} onStep={setStep}>
      {current === 0 && (
        <MarketStep
          s={s}
          intro={`Pick a market. The agent reads its D1, H4 and H1 trends, ${read?.source === 'model' ? 'the AI sums them up' : 'its rules sum them up'}, then you set up the trade.`}
          meaning={(r) => (r.market === 'mixed' ? 'For the agent: neither bias trades until D1 and H4 agree.' : `For the agent: a ${r.market === 'bullish' ? 'long' : 'short'} bias can trade from the start; the other side waits.`)}
          next={() => setStep(1)}
        />
      )}

      {current === 1 && (
        <>
          <Heading title="Long or Short?">
            Your bias for the session. While D1 and H4 both point your way, the agent scalps that side on a short chart, again and again, until your loss limit, your target or its time.
          </Heading>
          <ReadNote
            sym={sym}
            read={read}
            title="Recommendation"
            headline={
              read &&
              (read.market === 'mixed'
                ? `D1 and H4 do not line up on ${sym} right now, so neither side trades yet: either bias waits until both point its way.`
                : `${sym} is ${read.market} on D1 and H4. A ${read.market === 'bullish' ? 'long' : 'short'} bias can trade from the start; the other side waits.`)
            }
          />
          <ChoiceCards
            value={bias}
            onPick={(b) => (setBias(b), setStep(2))}
            options={(['long', 'short'] as const).map((b) => ({
              id: b,
              tone: b,
              title: b === 'long' ? 'Long bias' : 'Short bias',
              text: b === 'long' ? 'Profits when the price rises. Buys dips while D1 and H4 point up.' : 'Profits when the price falls. Sells bounces while D1 and H4 point down.',
              tag: read && <Badge tone={withTrend(b === 'long', read) ? 'ok' : undefined}>{withTrend(b === 'long', read) ? 'Matches D1 and H4: trades now' : 'Waits for D1 and H4'}</Badge>,
            }))}
          />
        </>
      )}

      {current === 2 && bias && (
        <SettingsStep
          title="Size and Risk"
          intro="Each scalp trades this size. The loss limit and the target end the whole session."
          aside={
            <b className={bias === 'long' ? 'up' : 'down'}>
              {bias === 'long' ? 'Long' : 'Short'} {sym}
            </b>
          }
          s={s}
          onMarket={() => setStep(0)}
          ok={ok}
          onReview={() => setStep(3)}
          settings={
            <>
              <div className="mode-panel">
                <div>
                  <span className="field-label">Market read</span>
                  {read ? (
                    <>
                      <TrendTag name="D1" t={read.d1} />
                      <TrendTag name="H4" t={read.h4} />
                      <Badge tone={match ? 'cyan' : 'warn'}>{match ? 'Follow' : 'Waiting'}</Badge>
                    </>
                  ) : (
                    <span className="muted">Reading D1 and H4…</span>
                  )}
                </div>
                <p>
                  {match
                    ? `Your ${bias} follows the market: the agent ${bias === 'long' ? 'buys dips (2 bar ranges under the 20-bar average)' : 'sells bounces (2 bar ranges over the 20-bar average)'} on the ${frame} chart, aiming 3 bar ranges out.`
                    : `D1 and H4 do not both point ${want} right now: the agent takes no scalp against them and waits until they do.`}
                </p>
              </div>
              <MoneyField
                label="Size per scalp (USD)"
                value={size}
                onChange={setSize}
                base={account?.equityUsd ?? null}
                shares={[0.05, 0.1, 0.25]}
                shareLabel="Share of equity"
                error={problems.size}
                hint={price && sizeN > 0 ? `≈ ${fmtSize(sizeN / price)} ${sym} each scalp` : undefined}
              />
              <LeverageField value={lev} onChange={setLev} note={`Each scalp needs about ${Number.isFinite(sizeN) ? fmtUsd(sizeN / lev) : '—'} of margin. This agent's orders use ${lev}x; your manual orders keep their own.`} />
              <Choice label="Chart" note="Replayed on past Pacifica and Phoenix prices, these rules lost money on every chart once fees were paid: between 0.07% and 0.13% of each scalp's size. Trading perps carries risk of loss." options={(['1m', '5m', '15m'] as const).map((id) => ({ id, label: id }))} value={frame} onChange={setFrame} />
              <Choice label="Session length" note="When it runs out, the agent closes any open scalp and stops." options={SESSIONS.map((h) => ({ id: String(h), label: hours(h) }))} value={session} onChange={setSession} />
              <MoneyField label="Session loss limit (USD)" value={loss} onChange={setLoss} base={sizeN > 0 ? sizeN : null} shares={[0.1, 0.2, 0.3, 0.5]} shareLabel="Share of the scalp size" error={problems.loss} hint="Once the session is down this much, the agent closes and stops." />
              <MoneyField
                label="Session target (USD)"
                value={target}
                onChange={setTarget}
                base={sizeN > 0 ? sizeN : null}
                shares={[0.1, 0.2, 0.5]}
                shareLabel="Share of the scalp size"
                off
                error={problems.target}
                hint={targetN > 0 ? 'Once the session is up this much, the agent closes and stops.' : 'Off: the session runs until its loss limit, its time, or you stop it.'}
              />
              <Choice label="Venue" className="venue-seg" options={venueOptions('scalp')} value={venue} onChange={setVenue} />
            </>
          }
          summary={
            <>
              <Line k="Equity" v={fmtUsd(account?.equityUsd)} />
              <Line k="Each scalp" v={Number.isFinite(sizeN) ? fmtUsd(sizeN) : '—'} />
              <Line k="Leverage" v={`${lev}x`} />
              <Line k="Margin per scalp" v={Number.isFinite(sizeN) ? fmtUsd(sizeN / lev) : '—'} />
              <Line k="Trigger" v={trigger} />
              <Line k="Target and stop" v="3 bar ranges each" />
              <Line k="Time stop" v={`48 bars, ${hours((48 * FRAME_MIN[frame]) / 60)}`} />
              <Line k="Session loss limit" v={Number.isFinite(lossN) ? `−${fmtUsd(lossN)}` : '—'} tone="down" />
              <Line k="Session target" v={targetN > 0 ? `+${fmtUsd(targetN)}` : 'Off'} tone={targetN > 0 ? 'up' : undefined} />
              <Line k="Session length" v={hours(Number(session))} />
              <Line k="Fees per scalp, at most" v={Number.isFinite(sizeN) ? fmtUsd((sizeN * 2 * taker) / 10_000) : '—'} />
              <Line k="Size review" v={governor} />
            </>
          }
          note={`Flume's server watches each scalp's stop and target every second and closes at market, so they hold while the server runs. A scalp never risks more than the loss limit left. ${read?.source === 'model' ? 'The AI only sizes the next scalps; it never places an order.' : 'The size of the next scalps follows fixed rules.'}`}
        />
      )}

      {current === 3 && bias && (
        <ReviewStep
          run={run}
          label="Start Agent"
          onEdit={() => setStep(2)}
          onStart={() => run.start({ sym, bias, frame, venue, sizeUsd: sizeN, lossLimitUsd: lossN, profitTargetUsd: targetN, hours: Number(session), leverage: lev })}
          intro={`The agent reads D1 and H4 and, while both point ${want}, scalps your ${bias} on the ${frame} chart, one position at a time, until the session is down ${fmtUsd(lossN)}${targetN > 0 ? ` or up ${fmtUsd(targetN)}` : ''}, or after ${hours(Number(session))}. ${read?.source === 'model' ? 'The AI reviews' : 'Rules review'} the size every 15 minutes. You can stop it from the Agentic page at any time.`}
          rows={[
            ['Market', `${sym}, ${bias} bias`],
            ['Each scalp', `${fmtUsd(sizeN)}${price ? ` ≈ ${fmtSize(sizeN / price)} ${sym}` : ''}`],
            ['Leverage', `${lev}x, ${fmtUsd(sizeN / lev)} margin a scalp`],
            ['Trigger', trigger],
            ['Venue', venue === 'auto' ? 'Best price per scalp' : `${VENUE_NAMES[venue]} only`],
            ['Session loss limit', `−${fmtUsd(lossN)}`],
            ['Session target', targetN > 0 ? `+${fmtUsd(targetN)}` : 'Off'],
            ['Session length', hours(Number(session))],
            ['Size review', governor],
          ]}
        />
      )}
    </Wizard>
  );
}

const TrendTag = ({ name, t }: { name: string; t: Trend }) => (
  <span className={`trend-tag ${TREND[t].tone}`}>
    {name} {TREND[t].arrow} {TREND[t].label}
  </span>
);

// ── The market read ──────────────────────────────────────────────────────────
const signed = (n: number, d = 2) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(d)}`;
const overallOf = (r: Insight): Trend => (r.market === 'mixed' ? 'neutral' : r.market);

export const TrendIcon = ({ t, size = 14 }: { t: Trend; size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {t === 'bullish' ? <path d="M3 11l4-4 2 2 4-4M9.5 5H13v3.5" /> : t === 'bearish' ? <path d="M3 5l4 4 2-2 4 4M9.5 11H13V7.5" /> : <path d="M3 8h10M10 5l3 3-3 3" />}
  </svg>
);
export const Trend = ({ t }: { t: Trend }) => (
  <span className={`trend ${t}`} title={TREND[t].label}>
    <TrendIcon t={t} />
    <span className="trend-label">{TREND[t].label}</span>
  </span>
);

/** One market to pick: its price, its day and its D1 + H4 verdict, so markets compare before one is chosen. */
function MarketTile({ sym, on, onPick }: { sym: string; on: boolean; onPick: () => void }) {
  const { markets } = useApp();
  const m = markets?.find((x) => x.sym === sym);
  const r = usePoll<Insight>(`/agent/read?sym=${sym}`, 60_000);
  const c = dayChange(m);
  return (
    <button type="button" role="radio" aria-checked={on} className={`mtile${on ? ' on' : ''}`} onClick={onPick}>
      <span className="mtile-top">
        <TokenIcon sym={sym} size={22} />
        <b>{sym}</b>
        {r && (
          <span className={`verdict ${overallOf(r)}`}>
            <TrendIcon t={overallOf(r)} size={12} />
            {r.market === 'mixed' ? 'Mixed' : TREND[r.market].label}
          </span>
        )}
      </span>
      <span className="mtile-price">
        <b className="num">{fmtPrice(midOf(m))}</b>
        {c !== null && <span className={`num ${c >= 0 ? 'up' : 'down'}`}>{`${signed(c)}% 24h`}</span>}
      </span>
    </button>
  );
}

/** The chosen market: the verdict and what it means here, trend by timeframe, the AI's sentences, the nearest levels. */
function ReadPanel({ sym, read, price, meaning }: { sym: string; read: Insight | null; price: number | null; meaning?: (r: Insight) => string }) {
  if (!read || read.sym !== sym) {
    return (
      <section className="readp" aria-busy="true" aria-label={`${sym} market read`}>
        <header className="readp-head">
          <span className="verdict-badge neutral" />
          <div>
            <h2>Reading {sym} on D1, H4 and H1…</h2>
          </div>
        </header>
        <div className="readp-body">
          <div className="readp-main">
            <div className="skeleton" />
            <div className="skeleton" />
          </div>
        </div>
      </section>
    );
  }
  const overall = overallOf(read);
  const headline =
    read.market === 'mixed'
      ? `${sym} is mixed: D1 and H4 disagree`
      : `${sym} is ${read.market} on D1 and H4${read.aligned ? ', and H1 agrees' : read.h1 === 'neutral' ? ', with H1 flat' : ', with H1 pulling back'}`;
  return (
    <section className={`readp ${overall}`} aria-label={`${sym} market read`} aria-live="polite">
      <header className="readp-head">
        <span className={`verdict-badge ${overall}`}>
          <TrendIcon t={overall} size={20} />
        </span>
        <div>
          <h2>{headline}</h2>
          {meaning && <p>{meaning(read)}</p>}
        </div>
      </header>
      <div className="readp-body">
        <div className="readp-main">
          <TrendTable read={read} />
          <SmartMoneyNote sm={read.smartMoney} />
          <section className="airead" aria-label={read.source === 'model' ? 'AI read' : 'Rule read'}>
            <div>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
                <path d="M5 6h6M5 8h4" />
              </svg>
              <b>{read.source === 'model' ? 'AI read' : 'Rule read'}</b>
            </div>
            <p>{read.summary}</p>
          </section>
        </div>
        <LevelLadder read={read} price={price ?? read.price} />
      </div>
    </section>
  );
}

/** D1, H4 and H1 side by side: the trend, how far the last closed bar sits from its 20 EMA (the agent's input, not the live price), and which way that EMA is moving. */
function TrendTable({ read }: { read: Insight }) {
  const rows = (['d1', 'h4', 'h1'] as const).map((k) => ({ k, t: read[k], f: read.frames[k] }));
  const top = Math.max(0.5, ...rows.map((r) => Math.abs(r.f.distPct)));
  return (
    <table className="ttable">
      <thead>
        <tr>
          <th>Chart</th>
          <th>Trend</th>
          <th>Last close vs 20 EMA</th>
          <th className="r">EMA over 5 bars</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ k, t, f }) => (
          <tr key={k}>
            <td className="tf">{k.toUpperCase()}</td>
            <td>
              <Trend t={t} />
            </td>
            <td>
              <span className="dbar">
                <span className="dbar-track" aria-hidden="true">
                  <i className={f.distPct >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(f.distPct) / top) * 50}%` }} />
                </span>
                <b className={`num ${f.distPct >= 0 ? 'up' : 'down'}`}>{`${signed(f.distPct)}%`}</b>
              </span>
            </td>
            <td className={`r num ${f.slopePct >= 0 ? 'up' : 'down'}`}>{`${signed(f.slopePct)}%`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The nearest resistances and supports, ordered around the price, with how far each one is. */
function LevelLadder({ read, price }: { read: Insight; price: number }) {
  const levels = levelsOf(read).map((l) => ({ ...l, dist: ((l.price - price) / price) * 100 }));
  const top = Math.max(0.5, ...levels.map((l) => Math.abs(l.dist)));
  const above = levels.filter((l) => l.price > price).sort((a, b) => b.price - a.price);
  const below = levels.filter((l) => l.price <= price).sort((a, b) => b.price - a.price);
  const row = (l: (typeof levels)[number]) => (
    <li key={l.kind + l.tf + l.price} className={`ladder-row ${l.price > price ? 'res' : 'sup'}`}>
      <span>
        {l.price > price ? 'Resistance' : 'Support'} <span className="muted">{l.tf}</span>
      </span>
      <b className="num">{fmtPrice(l.price)}</b>
      <span className="ladder-dist">
        <span className="ladder-bar" aria-hidden="true">
          <i style={{ width: `${Math.max(4, (Math.abs(l.dist) / top) * 100)}%` }} />
        </span>
        <span className="num">{`${signed(l.dist, 1)}%`}</span>
      </span>
    </li>
  );
  return (
    <section className="ladder" aria-label="Levels around the price">
      <h3>Levels around the price</h3>
      <ol>
        {above.map(row)}
        <li className="ladder-now">
          <span>Price now</span>
          <b className="num">{fmtPrice(price)}</b>
        </li>
        {below.map(row)}
      </ol>
      <p className="hint">The highs and lows of the last 20 bars on D1, H4 and H1 nearest the price.</p>
    </section>
  );
}

/** The nearest highs above the price and lows below it, from the timeframes' 20-bar ranges: two of each at most. */
function levelsOf(r: Insight) {
  const all = (['d1', 'h4', 'h1'] as const).map((k) => ({ tf: k.toUpperCase(), ...r.frames[k] })).filter((f) => f.closes.length);
  const nearest = (kind: 'Resistance' | 'Support', ls: { price: number; tf: string }[]) => {
    const out: { kind: typeof kind; price: number; tf: string }[] = [];
    for (const l of ls) if (!out.length || Math.abs(l.price - out.at(-1)!.price) / r.price > 0.001) out.push({ kind, ...l });
    return out.slice(0, 2);
  };
  return [
    ...nearest('Resistance', all.filter((f) => f.high > r.price).map((f) => ({ price: f.high, tf: f.tf })).sort((a, b) => a.price - b.price)),
    ...nearest('Support', all.filter((f) => f.low < r.price).map((f) => ({ price: f.low, tf: f.tf })).sort((a, b) => b.price - a.price)),
  ];
}

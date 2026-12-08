// Agentic: strategies that trade on their own once started, after Monday's setup. The page opens on one card per
// strategy and the plans already running; a card's button opens its setup (?new=agent|pair|twap).
import { useState, type ReactNode } from 'react';
import { api, fmtDateTime, fmtPrice, fmtTime, fmtUsd, usePoll, VENUE_NAMES, VENUE_SHORT, VENUES, type Insight, type PlanView } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge, Card, Market } from '../ui.tsx';
import { PairCard, PairSetup } from './pairs.tsx';
import { AgentSetup, SmartMoneyNote, Trend } from './setup.tsx';
import { TwapCard, TwapSetup } from './twap.tsx';

const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const ICONS = {
  agent: icon(
    <>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
    </>,
  ),
  pair: icon(<path d="M4 8h15l-4-4M20 16H5l4 4" />),
  twap: icon(<path d="M6 3h12M6 21h12M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9" />),
};

export function AgenticPage() {
  const { search } = useApp();
  const view = new URLSearchParams(search).get('new');
  const Setup = view === 'agent' ? AgentSetup : view === 'pair' ? PairSetup : view === 'twap' ? TwapSetup : null;
  if (!Setup) return <Landing />;
  return (
    <div className="page">
      <Setup />
    </div>
  );
}

function Landing() {
  const { plans } = useApp();
  const running = plans.filter((p) => p.status !== 'done');
  const shown = [...running, ...plans.filter((p) => p.status === 'done').slice(0, 6)];
  const of = (k: PlanView['kind']) => running.filter((p) => p.kind === k);
  // Only the card the user clicks (or tabs into) is highlighted, and its button turns primary.
  const [active, setActive] = useState<PlanView['kind'] | null>('agent');
  const pick = (k: PlanView['kind']) => ({ active: active === k, onPick: () => setActive(k) });
  return (
    <div className="page">
      <header className="setup-hero">
        <h1>Agentic</h1>
        <p>Choose how Flume trades for you. Manual trading waits for your click; these run on their own, side by side, from your own Pacifica and Phoenix accounts and inside your risk limits.</p>
      </header>
      <div className="strategies">
        <AgentStrategy running={of('agent')} {...pick('agent')} />
        <PairStrategy running={of('pair')} {...pick('pair')} />
        <TwapStrategy running={of('twap')} {...pick('twap')} />
      </div>
      <Card title="Your plans" aside={<span className="muted num">{running.length} running</span>}>
        {shown.length > 0 ? (
          <div className="plan-list">
            {shown.map((p) => (
              <PlanCard key={p.id} p={p} />
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <b>No plans yet</b>
            <span>Set up one of the strategies above. Each plan runs here, next to your manual trades, inside your risk limits.</span>
          </div>
        )}
      </Card>
    </div>
  );
}

// ── Strategy cards: each shows the market through its own lens, live ─────────
function StrategyHead({ id, title, text, running }: { id: keyof typeof ICONS; title: string; text: string; running: PlanView[] }) {
  const pnl = running.reduce((n, p) => n + (p.state.pnlUsd ?? 0), 0);
  return (
    <header className="strat-head">
      <span className="strat-icon">{ICONS[id]}</span>
      <div>
        <h2 id={`${id}-title`}>{title}</h2>
        <p>{text}</p>
      </div>
      {running.length ? (
        <span className="strat-status on">
          <i aria-hidden="true" />
          {running.length} running
          {id !== 'twap' && <b className={`num ${pnl >= 0 ? 'up' : 'down'}`}>{fmtUsd(pnl)}</b>}
        </span>
      ) : (
        <span className="strat-status">Idle</span>
      )}
    </header>
  );
}

function StrategyFoot({ meta, cta, to, primary }: { meta?: ReactNode; cta: string; to: string; primary?: boolean }) {
  const { go } = useApp();
  return (
    <footer className="strat-foot">
      <span className="strat-meta">{meta}</span>
      <button type="button" className={`strat-cta${primary ? ' primary' : ''}`} onClick={() => go(to)}>
        {cta}
      </button>
    </footer>
  );
}

type CardProps = { running: PlanView[]; active: boolean; onPick: () => void };

function AgentStrategy({ running, active, onPick }: CardProps) {
  const { config } = useApp();
  const syms = config?.markets ?? ['SOL', 'BTC', 'ETH'];
  const [pick, setPick] = useState<string | null>(null);
  const sel = pick ?? syms[0] ?? 'SOL';
  const read = usePoll<Insight>(`/agent/read?sym=${sel}`, 60_000);
  const ai = read?.source === 'model'; // the model is optional: without it, rules read the market and size the scalps
  return (
    <article className={`strat strat-agent${active ? ' is-active' : ''}`} aria-labelledby="agent-title" onClick={onPick} onFocus={onPick}>
      <StrategyHead id="agent" title="Agentic Trade" text={`Your long or short bias, scalped by code on a short chart. ${ai ? 'The AI reads the market before you start and sizes' : 'Rules read the market before you start and size'} every scalp while it runs.`} running={running} />
      <table className="strat-table">
        <thead>
          <tr>
            <th>Market</th>
            <th>D1</th>
            <th>H4</th>
            <th className="r">The agent now</th>
          </tr>
        </thead>
        <tbody>
          {syms.map((sym) => (
            <AgentRow key={sym} sym={sym} selected={sym === sel} onSelect={() => setPick(sym)} />
          ))}
        </tbody>
      </table>
      <section className="strat-read" aria-live="polite" aria-label={`Market read for ${sel}`}>
        <div>
          <Market sym={sel} />
          <span className="muted">{read ? (read.source === 'model' ? 'AI read' : 'Rule read') : 'Reading…'}</span>
        </div>
        <p>{read?.sym === sel ? read.summary : 'Reading D1, H4 and H1…'}</p>
        {read?.sym === sel && <SmartMoneyNote sm={read.smartMoney} />}
      </section>
      <ol className="strat-flow" aria-label="How it trades">
        <li>Trades only with D1 and H4</li>
        <li>Enters a 2-range pullback</li>
        <li>Target and stop 3 ranges out</li>
        <li>{ai ? 'AI resizes' : 'Rules resize'} every 15 min</li>
      </ol>
      <StrategyFoot primary={active} to="/agentic?new=agent" cta="Set up an agent" />
    </article>
  );
}

function AgentRow({ sym, selected, onSelect }: { sym: string; selected: boolean; onSelect: () => void }) {
  const r = usePoll<Insight>(`/agent/read?sym=${sym}`, 60_000);
  const pickCell = (
    <td>
      <button type="button" className="row-pick" aria-pressed={selected} title={`Show the market read for ${sym}`} onClick={onSelect}>
        <Market sym={sym} />
      </button>
    </td>
  );
  if (!r)
    return (
      <tr className={selected ? 'picked' : undefined}>
        {pickCell}
        <td colSpan={3} className="muted">
          Reading D1 and H4…
        </td>
      </tr>
    );
  return (
    <tr className={selected ? 'picked' : undefined} onClick={onSelect}>
      {pickCell}
      <td>
        <Trend t={r.d1} />
      </td>
      <td>
        <Trend t={r.h4} />
      </td>
      <td className="r">
        <span className={`stance ${r.market}`}>{r.market === 'bullish' ? 'Long bias trades' : r.market === 'bearish' ? 'Short bias trades' : 'Waits for D1 and H4'}</span>
      </td>
    </tr>
  );
}

function PairStrategy({ running, active, onPick }: CardProps) {
  const { markets } = useApp();
  const rows = (markets ?? []).map((m) => ({ sym: m.sym, f: m.funding }));
  const top = Math.max(1e-12, ...rows.map((r) => r.f?.apr ?? 0));
  const best = rows.filter((r) => r.f).sort((a, b) => b.f!.apr - a.f!.apr)[0];
  const pct = (apr: number) => `${(apr * 100).toFixed(2)}%`;
  return (
    <article className={`strat${active ? ' is-active' : ''}`} aria-labelledby="pair-title" onClick={onPick} onFocus={onPick}>
      <StrategyHead id="pair" title="Delta-neutral" text="Long on one venue, short on the other: price moves cancel out and the pair earns the funding gap between them." running={running} />
      <table className="strat-table">
        <thead>
          <tr>
            <th>Market</th>
            <th>Funding gap, a year</th>
            <th className="r">Long · Short</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ sym, f }) => (
            <tr key={sym}>
              <td>
                <Market sym={sym} />
              </td>
              <td>
                {f ? (
                  <span className="bar-cell">
                    <span className="bar">
                      <i style={{ width: `${Math.max(4, (f.apr / top) * 100)}%` }} />
                    </span>
                    <b className="num">{pct(f.apr)}</b>
                  </span>
                ) : (
                  <span className="muted">Waiting for rates</span>
                )}
              </td>
              <td className="r num" title={f ? `Long ${VENUE_NAMES[f.longVenue]}, short ${VENUE_NAMES[f.shortVenue]}` : undefined}>
                {f ? `${VENUE_SHORT[f.longVenue]} · ${VENUE_SHORT[f.shortVenue]}` : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <StrategyFoot
        primary={active}
        to="/agentic?new=pair"
        cta="New pair"
        meta={
          best ? (
            <>
              Best now <b>{best.sym}</b> at {pct(best.f!.apr)} a year, before fees
            </>
          ) : (
            "Waiting for both venues' funding"
          )
        }
      />
    </article>
  );
}

function TwapStrategy({ running, active, onPick }: CardProps) {
  const { markets } = useApp();
  // What taking liquidity costs right now on each venue: half the spread plus the taker fee.
  const cost = (v: { spreadBps: number | null; takerFeeBps: number | null }) => (v.spreadBps === null || v.takerFeeBps === null ? null : v.spreadBps / 2 + v.takerFeeBps);
  const rows = (markets ?? []).map((m) => ({ sym: m.sym, costs: VENUES.map((venue) => ({ venue, bps: cost(m.venues.find((x) => x.venue === venue) ?? { spreadBps: null, takerFeeBps: null }) })) }));
  const top = Math.max(1e-9, ...rows.flatMap((r) => r.costs.map((c) => c.bps ?? 0)));
  return (
    <article className={`strat strat-twap${active ? ' is-active' : ''}`} aria-labelledby="twap-title" onClick={onPick} onFocus={onPick}>
      <StrategyHead id="twap" title="TWAP" text="One large order built in slices over minutes or hours, so it does not walk a thin book. Each slice goes where it costs less." running={running} />
      <table className="strat-table">
        <thead>
          <tr>
            <th>Market</th>
            {VENUES.map((v) => (
              <th key={v}>{VENUE_NAMES[v]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ sym, costs }) => {
            const known = costs.filter((c) => c.bps !== null);
            // No winner on a tie, as the cells show it (4.1 vs 4.1).
            const cheapest = known.length === 2 && known[0]!.bps!.toFixed(1) !== known[1]!.bps!.toFixed(1) ? known.reduce((a, b) => (b.bps! < a.bps! ? b : a)).venue : null;
            return (
              <tr key={sym}>
                <td>
                  <Market sym={sym} />
                </td>
                {costs.map(({ venue, bps }) => (
                  <td key={venue}>
                    {bps === null ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className={`bar-cell${venue === cheapest ? ' best' : ''}`}>
                        <span className="bar">
                          <i style={{ width: `${Math.max(4, (bps / top) * 100)}%` }} />
                        </span>
                        <b className="num">{bps.toFixed(1)} bps</b>
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <StrategyFoot primary={active} to="/agentic?new=twap" cta="New TWAP" meta="Cost to take now: half the spread plus the taker fee. Cheaper venue in green." />
    </article>
  );
}

function PlanCard({ p }: { p: PlanView }) {
  const { toast } = useApp();
  // Busy from the click until the plan's own state takes the button away; a refusal frees it again.
  const [busy, setBusy] = useState(false);
  const cancel = (done: string) => () => {
    setBusy(true);
    api(`/plans/${p.id}/cancel`, {}).then(() => toast(done), (e: Error) => (toast(e.message, 'bad'), setBusy(false)));
  };
  if (p.kind === 'agent') return <AgentCard p={p} busy={busy} onStop={cancel(`Stopping agent #${p.id}.`)} />;
  if (p.kind === 'pair') return <PairCard p={p} busy={busy} onClose={cancel(`Closing pair #${p.id}: both legs.`)} />;
  return <TwapCard p={p} busy={busy} onCancel={cancel('TWAP cancelled.')} />;
}

const OUTCOME: Record<string, [string, 'ok' | 'warn' | 'bad' | undefined]> = {
  take_profit: ['target reached', 'ok'],
  expired: ['time up', undefined],
  stopped: ['stopped', undefined],
  stop_loss: ['loss limit', 'warn'],
  close_incomplete: ['close incomplete', 'bad'],
  closed_elsewhere: ['closed outside', 'warn'],
  killed: ['killed', 'bad'],
};
const ARROW = { bullish: '↑', bearish: '↓', neutral: '→' } as const;
const TREND_TONE = { bullish: 'up', bearish: 'down', neutral: 'muted' } as const;

function AgentCard({ p, busy, onStop }: { p: PlanView; busy: boolean; onStop: () => void }) {
  const st = p.state;
  const done = p.status === 'done';
  const sc = st.scalp;
  const badge: [string, 'ok' | 'warn' | 'bad' | 'cyan' | undefined] = done
    ? (OUTCOME[p.outcome ?? ''] ?? [p.outcome ?? 'done', undefined])
    : st.phase === 'holding' ? [sc?.side === 'buy' ? 'long' : 'short', 'ok'] : st.phase === 'closing' ? ['closing', 'warn'] : ['watching', 'cyan'];
  return (
    <article className="plan">
      <header>
        <b>
          #{p.id} · {p.sym}-PERP · {p.input.bias === 'long' ? 'Long' : 'Short'} bias · {p.input.frame}
          {p.input.leverage ? ` · ${p.input.leverage}x` : ''}
        </b>
        <Badge tone={badge[1]}>{badge[0]}</Badge>
        <span className="muted">{fmtDateTime(p.createdAt)} UTC</span>
      </header>
      {!done && <p className="agent-now">{st.note}</p>}
      <div className="stats-strip">
        <div>
          <span>Trend</span>
          <b className="num">
            D1 <span className={TREND_TONE[st.d1 as 'bullish']}>{ARROW[st.d1 as 'bullish']}</span> H4 <span className={TREND_TONE[st.h4 as 'bullish']}>{ARROW[st.h4 as 'bullish']}</span>
          </b>
        </div>
        <div>
          <span>Scalps</span>
          <b className="num">
            {st.scalps} · {st.wins} won
          </b>
        </div>
        <div>
          <span>This scalp</span>
          <b className={`num ${sc?.filledAt && st.pnlUsd - sc.entryPnl < 0 ? 'down' : 'up'}`}>{sc?.filledAt ? fmtUsd(st.pnlUsd - sc.entryPnl) : '—'}</b>
        </div>
        <div>
          <span>Session</span>
          <b className={`num ${st.pnlUsd >= 0 ? 'up' : 'down'}`}>{fmtUsd(st.pnlUsd)}</b>
        </div>
        <div>
          <span>Size</span>
          <b className="num">
            {st.sizeMult.toFixed(2)}× of {fmtUsd(p.input.sizeUsd)}
          </b>
        </div>
      </div>
      {sc && (
        <p className="agent-now num">
          Entry {fmtPrice(sc.entry)} · target {fmtPrice(sc.tp)} · stop {fmtPrice(sc.sl)}
          {sc.filledAt && (sc.stops ? ` · held by ${VENUE_NAMES[sc.stops.venue as keyof typeof VENUE_NAMES]}` : ' · watched by Flume')}
        </p>
      )}
      {st.governor && (
        <p className="agent-gov">
          <b>{st.governor.source === 'model' ? 'AI governor' : 'Rules'}</b> <time className="num">{fmtTime(st.governor.at)} UTC</time> {st.governor.reason}
        </p>
      )}
      <ol className="agent-log" aria-label="Decisions">
        {[...st.log].reverse().map((l: { at: number; text: string }, i: number) => (
          <li key={i}>
            <time className="num">{fmtTime(l.at)} UTC</time>
            <span>{l.text}</span>
          </li>
        ))}
      </ol>
      {!done && st.ending !== 'stopped' && (
        <button type="button" className="mini-btn" disabled={busy} onClick={onStop}>
          {st.phase === 'waiting' ? 'Stop agent' : 'Stop and close'}
        </button>
      )}
    </article>
  );
}

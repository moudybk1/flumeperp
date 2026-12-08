import { Component, useEffect, useId, useRef, useState, type ReactNode, type ToggleEvent } from 'react';
import { fmtUsd, VENUE_NAMES, VENUE_SHORT, type Account, type PlanView, type Venue } from './api.ts';

export const Chevron = () => (
  <svg className="chev" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M3 4.5 6 7.5 9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Token logos by market symbol, drawn on a 32px disc. */
const TOKEN_ART: Record<string, ReactNode> = {
  SOL: (
    <>
      <defs>
        <linearGradient id="token-sol" x1="8.9" y1="22.1" x2="23.4" y2="9.9" gradientUnits="userSpaceOnUse">
          <stop stopColor="#9945FF" />
          <stop offset="1" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15.5" fill="#000" stroke="#2A3649" />
      <path fill="url(#token-sol)" d="M11.4 9.9h12l-2.5 2.6h-12zM8.9 14.7h12l2.5 2.6h-12zM11.4 19.5h12l-2.5 2.6h-12z" />
    </>
  ),
  BTC: (
    <>
      <circle cx="16" cy="16" r="16" fill="#F7931A" />
      <path
        fill="#FFF"
        d="M23.189 14.02c.314-2.096-1.283-3.223-3.465-3.975l.708-2.84-1.728-.43-.69 2.765c-.454-.114-.92-.22-1.385-.326l.695-2.783L15.596 6l-.708 2.839c-.376-.086-.746-.17-1.104-.26l.002-.009-2.384-.595-.46 1.846s1.283.294 1.256.312c.7.175.826.638.805 1.006l-.806 3.235c.048.012.11.03.18.057l-.183-.045-1.13 4.532c-.086.212-.303.531-.793.41.018.025-1.256-.313-1.256-.313l-.858 1.978 2.25.561c.418.105.828.215 1.231.318l-.715 2.872 1.727.43.708-2.84c.472.127.93.245 1.378.357l-.706 2.828 1.728.43.715-2.866c2.948.558 5.164.333 6.097-2.333.752-2.146-.037-3.385-1.588-4.192 1.13-.26 1.98-1.003 2.207-2.538zm-3.95 5.538c-.533 2.147-4.148.986-5.32.695l.95-3.805c1.172.293 4.929.872 4.37 3.11zm.535-5.569c-.487 1.953-3.495.96-4.47.717l.86-3.45c.975.243 4.118.696 3.61 2.733z"
      />
    </>
  ),
  ETH: (
    <>
      <circle cx="16" cy="16" r="16" fill="#627EEA" />
      <g fill="#FFF">
        <path fillOpacity=".602" d="M16.498 4v8.87l7.497 3.35z" />
        <path d="M16.498 4 9 16.22l7.498-3.35z" />
        <path fillOpacity=".602" d="M16.498 21.968v6.027L24 17.616z" />
        <path d="M16.498 27.995v-6.028L9 17.616z" />
        <path fillOpacity=".2" d="m16.498 20.573 7.497-4.353-7.497-3.348z" />
        <path fillOpacity=".602" d="m9 16.22 7.498 4.353v-7.701z" />
      </g>
    </>
  ),
};

/** A market's token logo; a symbol without art gets its initial on a neutral disc. */
export const TokenIcon = ({ sym, size = 20 }: { sym: string; size?: number }) => (
  <svg className="token" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    {TOKEN_ART[sym] ?? (
      <>
        <circle cx="16" cy="16" r="16" fill="#2A3649" />
        <text x="16" y="21.5" textAnchor="middle" fontSize="15" fontWeight="700" fill="#F4F6F9">
          {sym[0]}
        </text>
      </>
    )}
  </svg>
);

/** Token logo and market name, for table cells. */
export const Market = ({ sym, strong }: { sym: string; strong?: boolean }) => {
  const Tag = strong ? 'b' : 'span';
  return (
    <Tag className="mkt">
      <TokenIcon sym={sym} size={18} />
      {sym}-PERP
    </Tag>
  );
};

export const Soon = () => <span className="soon">Soon</span>;

export const VenueTag = ({ venue }: { venue: Venue }) => (
  <span className={`venue-tag ${venue}`} title={VENUE_NAMES[venue]}>
    {VENUE_SHORT[venue]}
  </span>
);

/** A row of panel tabs; `tools` sit on the right of the header. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  tools,
  label,
}: {
  tabs: { id: T; label: ReactNode; disabled?: boolean; name?: string }[];
  value: T;
  onChange: (id: T) => void;
  tools?: ReactNode;
  label: string;
}) {
  return (
    <div className="phead">
      <div
        role="tablist"
        aria-label={label}
        style={{ display: 'flex' }}
        onKeyDown={(e) => {
          // Arrow keys, Home and End move between the tabs (the selected one holds the Tab stop).
          const on = tabs.filter((t) => !t.disabled);
          const i = on.findIndex((t) => t.id === value);
          const k = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? on.length - 1 : null;
          if (k === null || !on.length) return;
          e.preventDefault();
          const next = on[(k + on.length) % on.length]!;
          onChange(next.id);
          e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
        }}
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            className="ptab"
            data-tab={t.id}
            tabIndex={t.id === value ? 0 : -1}
            aria-selected={t.id === value}
            disabled={t.disabled}
            aria-label={t.name}
            title={t.disabled ? 'Coming soon' : undefined}
            onClick={() => onChange(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tools && <div className="phead-tools">{tools}</div>}
    </div>
  );
}

/** Pill buttons where one value is pressed. */
export function Seg<T extends string>({
  options,
  value,
  onChange,
  label,
  className = '',
}: {
  options: { id: T; label: ReactNode; disabled?: boolean }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={`seg ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} disabled={o.disabled} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The market picker on forms: one pill per market, each with its token logo. */
export const MarketSeg = ({ syms, value, onChange }: { syms: string[]; value: string; onChange: (s: string) => void }) => (
  <Seg
    label="Market"
    className="full"
    options={syms.map((s) => ({
      id: s,
      label: (
        <>
          <TokenIcon sym={s} size={16} />
          {s}
        </>
      ),
    }))}
    value={value}
    onChange={onChange}
  />
);

/** The venue as a small mark: filled dot = Pacifica, ring = Phoenix. */
export const VenueDot = ({ venue }: { venue: Venue }) => <i className={`vdot ${venue}`} role="img" title={VENUE_NAMES[venue]} aria-label={VENUE_NAMES[venue]} />;

/** A titled card; `aside` sits right of the title. */
export function Card({ title, aside, children, className = '' }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || aside) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {aside && <div className="card-aside">{aside}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

/** A labelled form field with an optional hint or error under it; `wide` spans the form's full width. */
export function Field({ label, hint, error, wide, children }: { label: ReactNode; hint?: ReactNode; error?: string | null; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`field${wide ? ' wide' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export const Badge = ({ tone, children }: { tone?: 'ok' | 'warn' | 'bad' | 'cyan'; children: ReactNode }) => (
  <span className={`flume-badge${tone === 'ok' ? ' flume-badge--ok' : tone === 'warn' ? ' flume-badge--warn' : tone === 'bad' ? ' flume-badge--danger' : tone === 'cyan' ? ' flume-badge--cyan' : ''}`}>
    {children}
  </span>
);

/** A page that throws while rendering shows this instead of a blank app; the server keeps every order and plan. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <div className="empty-state" role="alert">
          <b>This page stopped working.</b>
          <span>Your orders, positions and plans are on the server and keep running.</span>
          <span className="num">{this.state.error.message}</span>
          <button type="button" className="mini-btn" onClick={() => location.reload()}>
            Reload the page
          </button>
        </div>
      </div>
    );
  }
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <b>{title}</b>
      {children && <span>{children}</span>}
    </div>
  );
}

// ── Confirm: Flume's own dialog for a step that needs a yes, in place of the browser's confirm() ─────────────────
export type ConfirmTone = 'danger' | 'warn' | 'live';
type ConfirmAsk = { title: string; body: ReactNode; confirm: string; tone: ConfirmTone };
let ask: ((c: ConfirmAsk) => Promise<boolean>) | null = null;

/** Ask for a yes in a modal dialog. Resolves false on Cancel, Esc or a click beside it. */
export const confirmAction = (c: ConfirmAsk): Promise<boolean> => (ask ? ask(c) : Promise.resolve(window.confirm(c.title)));

const CONFIRM_ICON: Record<ConfirmTone, string> = {
  danger: 'M5.5 1.75h5l3.75 3.75v5l-3.75 3.75h-5L1.75 10.5v-5zM8 5v3.25M8 10.5v.5',
  warn: 'M8 2.25 14.25 13H1.75zM8 6.25v3M8 11v.5',
  live: 'M4.75 5.75h8.5l-2.5-2.5M11.25 10.25h-8.5l2.5 2.5',
};

/** Mounted once: shows the dialog confirmAction() asks for. Cancel comes first, so it holds the focus on open. */
export function ConfirmHost() {
  const box = useRef<HTMLDialogElement>(null);
  const [req, setReq] = useState<(ConfirmAsk & { resolve: (ok: boolean) => void }) | null>(null);
  useEffect(() => {
    ask = (c) =>
      new Promise<boolean>((resolve) =>
        setReq((prev) => {
          prev?.resolve(false); // a second ask replaces the first
          return { ...c, resolve };
        }),
      );
    return () => {
      ask = null;
    };
  }, []);
  useEffect(() => {
    if (req && !box.current?.open) box.current?.showModal();
  }, [req]);
  const done = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
    box.current?.close();
  };
  return (
    <dialog
      ref={box}
      className={`confirm tone-${req?.tone ?? 'warn'}`}
      aria-labelledby="confirm-title"
      aria-describedby="confirm-body"
      onCancel={(e) => {
        e.preventDefault();
        done(false);
      }}
      onClick={(e) => e.target === e.currentTarget && done(false)}
    >
      {req && (
        <div className="confirm-box">
          <span className="confirm-icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d={CONFIRM_ICON[req.tone]} />
            </svg>
          </span>
          <h2 id="confirm-title">{req.title}</h2>
          <div id="confirm-body" className="confirm-body">
            {req.body}
          </div>
          <div className="confirm-actions">
            <button type="button" className="confirm-cancel" onClick={() => done(false)}>
              Cancel
            </button>
            <button type="button" className="confirm-ok" onClick={() => done(true)}>
              {req.confirm}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

/** The Kill's question, the same from the bar and from the Risk page: what it closes, cancels and stops, and where. */
export function killAsk(account: Account | null, plans: PlanView[], mode: 'paper' | 'live' | undefined): ConfirmAsk {
  const legs = account?.positions.flatMap((p) => p.legs) ?? [];
  const notional = legs.reduce((n, l) => n + Math.abs(l.size) * (l.mark ?? l.entryPrice), 0);
  const orders = account?.venues.reduce((n, v) => n + v.orders.length, 0) ?? 0;
  const running = plans.filter((p) => p.status !== 'done').length;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  const what = [legs.length && `closes ${n(legs.length, 'position')} (${fmtUsd(notional)}) at market`, orders && `cancels ${n(orders, 'open order')}`, running && `stops ${n(running, 'running plan')}`].filter(Boolean);
  return {
    tone: 'danger',
    title: mode === 'live' ? 'Kill all trading on Mainnet?' : 'Kill all paper trading?',
    body: (
      <p>
        {what.length ? (
          <>
            On Pacifica and Phoenix, it <b>{what.join(', ').replace(/, ([^,]*)$/, ' and $1')}</b>.
          </>
        ) : (
          <>Nothing is open right now.</>
        )}{' '}
        New orders are then blocked until you resume on the Risk page.
      </p>
    ),
    confirm: 'Kill everything',
  };
}

/** Leverage presets, the same in the ticket and on the Risk page. */
export const LEVERAGES = [1, 2, 3, 5, 10, 20];
export function LevPicks({ value, onPick }: { value: number; onPick: (n: number) => void }) {
  return (
    <div className="lev-picks" role="group" aria-label="Leverage presets">
      {LEVERAGES.map((n) => (
        <button key={n} type="button" aria-pressed={n === value} onClick={() => onPick(n)}>
          {n}x
        </button>
      ))}
    </div>
  );
}

/** The Kill, the same in the top bar and on the Risk page. */
export function KillButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="kill-btn" onClick={onClick} disabled={disabled} title="Cancel every order and close every position on both venues" aria-label="Kill: cancel every order and close every position">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.5 1.75h5l3.75 3.75v5l-3.75 3.75h-5L1.75 10.5v-5zM5.75 8h4.5" />
      </svg>
      <span>Kill</span>
    </button>
  );
}

/** A small "i" that opens a short note under it: the explanation a tooltip gave, reachable by tap and keyboard too. */
export function Explain({ about, children }: { about: string; children: ReactNode }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  function place(e: ToggleEvent<HTMLDivElement>) {
    const b = btn.current?.getBoundingClientRect();
    if (e.newState !== 'open' || !b) return;
    const w = Math.min(300, innerWidth - 16); // the note's CSS width: not laid out yet before it opens
    e.currentTarget.style.top = `${Math.min(b.bottom + 6, innerHeight - 140)}px`;
    e.currentTarget.style.left = `${Math.min(Math.max(8, b.left + b.width / 2 - w / 2), innerWidth - w - 8)}px`;
  }
  return (
    <>
      <button ref={btn} type="button" className="explain" popoverTarget={id} aria-label={`About ${about}`} onClick={(e) => e.stopPropagation()}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 7.25v4M8 4.75v.5" />
        </svg>
      </button>
      <div id={id} popover="auto" className="explain-pop" role="note" onBeforeToggle={place}>
        {children}
      </div>
    </>
  );
}

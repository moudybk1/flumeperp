// Bottom panel of the terminal: positions, open orders, fills, routing decisions and running plans.
import { Children, cloneElement, isValidElement, useState, type ReactElement, type ReactNode } from 'react';
import { api, fmtBps, fmtPrice, fmtSize, fmtTime, fmtUsd, usePoll, VENUE_NAMES, VENUES, type FillRow, type OrderRecord, type RouteRow, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { confirmAction, Market, Tabs } from '../ui.tsx';

type Tab = 'positions' | 'orders' | 'fills' | 'routes' | 'plans';
const Count = ({ n }: { n: number }) => <span className="count">{n}</span>;
const KIND = { agent: 'Agent', pair: 'Pair', twap: 'TWAP' } as const;

export function ActivityPanel({ className }: { className: string }) {
  const { account, plans, bump, toast, refresh, go, me } = useApp();
  const [tab, setTab] = useState<Tab>('positions');
  const fills = usePoll<FillRow[]>(me ? '/fills?limit=100' : null, 10_000, bump) ?? [];
  const routes = usePoll<RouteRow[]>(me ? '/routes?limit=100' : null, 10_000, bump) ?? [];
  const legs = account?.positions.flatMap((p) => p.legs.map((l) => ({ ...l, sym: p.sym }))) ?? [];
  const syms = [...new Set(legs.map((l) => l.sym))];
  const orders = account?.venues.flatMap((v) => v.orders.map((o) => ({ ...o, venue: v.venue }))) ?? [];
  const running = plans.filter((p) => p.status !== 'done');
  // Requests in flight (Close all sends one per market): the Close and Cancel buttons wait for them, so a double click sends one.
  const [busy, setBusy] = useState(0);

  async function close(sym: string, venue?: Venue, managedBy?: string) {
    // A plan that still holds this position would find it gone mid-run: say so before closing it by hand.
    if (
      managedBy &&
      !(await confirmAction({
        tone: 'warn',
        title: 'Close a position a plan manages?',
        body: (
          <p>
            <b>{managedBy}</b> manages this position. Closing it by hand takes it away from the plan mid-run; the plan sees it closed.
          </p>
        ),
        confirm: 'Close anyway',
      }))
    )
      return;
    setBusy((n) => n + 1);
    try {
      const out = await api<OrderRecord[]>('/positions/close', { sym, venue });
      const bad = out.find((o) => o.status === 'rejected');
      const filled = out.filter((o) => o.fill);
      if (bad) toast(`${VENUE_NAMES[bad.venue!]}: ${bad.error}`, 'bad');
      else if (filled.length) toast(`${filled.map((o) => `Closed ${fmtSize(o.fill!.size)} ${sym} on ${VENUE_NAMES[o.venue!]} at ${fmtPrice(o.fill!.price)}`).join(' · ')}.`);
      else toast(venue ? `Close sent to ${VENUE_NAMES[venue]}.` : 'Close sent to every venue.');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy((n) => n - 1);
    }
    refresh();
  }
  async function closeAll() {
    // More than one position, or one a plan manages: say what goes before closing it all at market.
    const managed = [...new Set(legs.flatMap((l) => l.plans.map((p) => `${KIND[p.kind]} #${p.id}`)))];
    const notional = legs.reduce((n, l) => n + Math.abs(l.size) * (l.mark ?? l.entryPrice), 0);
    if (
      (managed.length || legs.length > 1) &&
      !(await confirmAction({
        tone: 'warn',
        title: 'Close all positions?',
        body: (
          <>
            <p>
              Closes <b>{legs.length === 1 ? '1 position' : `${legs.length} positions`}</b> ({fmtUsd(notional)}) at market.
            </p>
            {managed.length > 0 && (
              <p>
                <b>{managed.join(', ')}</b> {managed.length > 1 ? 'manage' : 'manages'} some of them. Closing them by hand takes them away from
                the plans mid-run; the plans see them closed.
              </p>
            )}
          </>
        ),
        confirm: 'Close all',
      }))
    )
      return;
    syms.forEach((s) => void close(s));
  }

  return (
    <section className={`panel ${className}`} aria-label="Positions and activity">
      <Tabs
        label="Activity"
        tabs={[
          { id: 'positions', label: <>Positions <Count n={legs.length} /></> },
          { id: 'orders', label: <>Open orders <Count n={orders.length} /></> },
          { id: 'fills', label: <>Fills <Count n={fills.length} /></> },
          { id: 'routes', label: <>Route history <Count n={routes.length} /></> },
          { id: 'plans', label: <>Plans <Count n={running.length} /></> },
        ]}
        value={tab}
        onChange={setTab}
        tools={
          tab === 'positions' && syms.length > 0 ? (
            <button type="button" className="mini-btn" disabled={busy > 0} onClick={closeAll}>
              Close all
            </button>
          ) : tab === 'routes' || tab === 'fills' ? (
            <button type="button" className="link-btn" onClick={() => go('/activity')}>
              Full history
            </button>
          ) : null
        }
      />
      <div className="pbody">
        {tab === 'positions' && (
          <Table className="pos-tbl" head={['Market', 'Venue', 'Side', 'Size', 'Value', 'Entry', 'Mark', 'PnL', 'Managed by', '']} right={[3, 4, 5, 6, 7, 9]} empty={legs.length ? null : 'No open positions. Orders from the ticket and from your plans show here.'}>
            {legs.map((l) => {
              const managed = l.plans.map((p) => `${KIND[p.kind]} #${p.id}`).join(', ');
              const manual = l.size - l.plans.reduce((n, p) => n + p.size, 0);
              return (
              <tr key={l.sym + l.venue}>
                <td>
                  <Market sym={l.sym} strong />
                </td>
                <td>{VENUE_NAMES[l.venue]}</td>
                <td className={l.size > 0 ? 'up' : 'down'}>{l.size > 0 ? 'Long' : 'Short'}</td>
                <td className="r num">{fmtSize(Math.abs(l.size))}</td>
                <td className="r num">{fmtUsd(l.mark === null ? null : Math.abs(l.size) * l.mark)}</td>
                <td className="r num">{fmtPrice(l.entryPrice)}</td>
                <td className="r num">{fmtPrice(l.mark)}</td>
                <td className={`r num pnl ${l.pnlUsd === null ? '' : l.pnlUsd >= 0 ? 'up' : 'down'}`}>{l.pnlUsd === null ? '—' : `${l.pnlUsd >= 0 ? '+' : '-'}${fmtUsd(Math.abs(l.pnlUsd))}`}</td>
                <td>
                  <span className="managed">
                    {l.plans.map((p) => (
                      <button key={p.id} type="button" className="plan-tag" title={`${fmtSize(Math.abs(p.size))} ${l.sym} of this position. Open it on the Agentic page.`} onClick={() => go('/agentic')}>
                        {KIND[p.kind]} #{p.id}
                      </button>
                    ))}
                    {(!l.plans.length || Math.abs(manual) * (l.mark ?? l.entryPrice) >= 1) && <span className="dim">Manual</span>}
                  </span>
                </td>
                <td className="r">
                  <button type="button" className="mini-btn" disabled={busy > 0} onClick={() => void close(l.sym, l.venue, managed || undefined)}>
                    Close
                  </button>
                </td>
              </tr>
              );
            })}
          </Table>
        )}
        {tab === 'orders' && (
          <Table head={['Time (UTC)', 'Market', 'Venue', 'Side', 'Size', 'Price', 'Filled', '']} right={[4, 5, 6, 7]} empty={orders.length ? null : 'No open orders. Limit orders rest on Pacifica.'}>
            {orders.map((o) => (
              <tr key={o.venue + o.ref}>
                <td className="num dim">{fmtTime(o.at)}</td>
                <td className="title">{o.sym}-PERP</td>
                <td>
                  {VENUE_NAMES[o.venue]} {o.external && <span className="flume-badge">Outside Flume</span>}
                </td>
                <td className={o.side === 'buy' ? 'up' : 'down'}>{o.side === 'buy' ? 'Buy' : 'Sell'}</td>
                <td className="r num">{fmtSize(o.size)}</td>
                <td className="r num">{fmtPrice(o.price)}</td>
                <td className="r num">{fmtSize(o.filled)}</td>
                <td className="r">
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={busy > 0}
                    onClick={() => {
                      setBusy((n) => n + 1);
                      api(`/orders/${o.ref}/cancel`, { venue: o.venue })
                        .then(() => (toast('Order cancelled.'), refresh()), (e: Error) => toast(e.message, 'bad'))
                        .finally(() => setBusy((n) => n - 1));
                    }}
                  >
                    Cancel
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        )}
        {tab === 'fills' && (
          <Table head={['Time (UTC)', 'Market', 'Venue', 'Side', 'Size', 'Price', 'Fee', 'Liquidity']} right={[4, 5, 6]} empty={fills.length ? null : 'No fills yet.'}>
            {fills.map((f) => (
              <tr key={f.id}>
                <td className="num dim">{fmtTime(f.ts)}</td>
                <td className="title">{f.sym}-PERP</td>
                <td>
                  {VENUE_NAMES[f.venue]} {f.external ? <span className="flume-badge">Outside Flume</span> : null}
                </td>
                <td className={f.side === 'buy' ? 'up' : 'down'}>{f.side === 'buy' ? 'Buy' : 'Sell'}</td>
                <td className="r num">{fmtSize(f.size)}</td>
                <td className="r num">{fmtPrice(f.price, 2)}</td>
                <td className="r num">{fmtUsd(f.fee)}</td>
                <td className="dim">{f.liquidity === 'maker' ? 'Maker' : 'Taker'}</td>
              </tr>
            ))}
          </Table>
        )}
        {tab === 'routes' && <RoutesTable routes={routes} />}
        {tab === 'plans' && (
          <Table head={['#', 'Kind', 'Market', 'Status', 'Progress', 'PnL', '']} right={[4, 5, 6]} empty={running.length ? null : 'No plans running. Start one on the Agentic page: it trades next to your manual orders.'}>
            {running.map((p) => (
              <tr key={p.id}>
                <td className="num dim">#{p.id}</td>
                <td className="title">{p.kind === 'twap' ? `TWAP ${p.input.side}` : p.kind === 'agent' ? `Agent · ${p.input.bias} bias` : `Pair · long ${VENUE_NAMES[p.input.longVenue as Venue]}`}</td>
                <td>{p.sym}-PERP</td>
                <td>{p.status}</td>
                <td className="r num">
                  {p.kind === 'agent' ? `${p.state.scalps} scalps` : `${p.state.slicesDone}/${p.input.slices}`}
                  {p.kind === 'twap' && ` · ${fmtUsd(p.state.sentUsd)} sent`}
                </td>
                {/* A TWAP only builds a position: what it sent is progress, not PnL. */}
                <td className={`r num ${p.kind === 'twap' ? 'dim' : (p.state.pnlUsd ?? 0) >= 0 ? 'up' : 'down'}`}>{p.kind === 'twap' ? '—' : fmtUsd(p.state.pnlUsd)}</td>
                <td className="r">
                  <button type="button" className="mini-btn" onClick={() => go('/agentic')}>
                    Open
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </section>
  );
}

/**
 * What routing to the cheaper venue saved, in dollars, over the last 500 routed orders (the history's cap): each
 * order's bps saved on its own notional. Orders sent to a named venue, or that the venue refused, count nothing.
 */
export function useSaved() {
  const { me, bump } = useApp();
  const routes = usePoll<RouteRow[]>(me ? '/routes?limit=500' : null, 30_000, bump);
  if (!routes) return null;
  let usd = 0;
  let orders = 0;
  for (const r of routes) {
    if (r.status === 'rejected' || r.pinned || !r.chosen || !(Number(r.saved_bps) > 0)) continue;
    const q = r.quotes.find((x) => x.venue === r.chosen);
    const px = q?.effectivePrice ?? q?.avgPrice;
    if (!px) continue;
    usd += (r.saved_bps! / 10_000) * r.size * px;
    orders++;
  }
  return { usd, orders, capped: routes.length >= 500 };
}

export function RoutesTable({ routes }: { routes: RouteRow[] }) {
  return (
    <Table
      head={['Time (UTC)', 'Market', 'Side', 'Size', 'Sent to', ...VENUES.map((v) => `${VENUE_NAMES[v]} all-in`), 'Saved']}
      right={[3, 5, 6, 7]}
      empty={routes.length ? null : 'No routing decisions yet. Each order keeps both venues’ all-in prices and the bps saved.'}
    >
      {routes.map((r) => (
        <tr key={r.id}>
          <td className="num dim">{fmtTime(r.at)}</td>
          <td className="title">{r.sym}-PERP</td>
          <td className={r.side === 'buy' ? 'up' : 'down'}>{r.side === 'buy' ? 'Buy' : 'Sell'}</td>
          <td className="r num">{fmtSize(r.size)}</td>
          <td>
            {r.chosen ? VENUE_NAMES[r.chosen] : 'none'}
            {r.pinned && <span className="flume-badge">Named</span>}
            {r.status === 'rejected' && <span className="flume-badge">Refused</span>}
          </td>
          {VENUES.map((v) => {
            const q = r.quotes.find((x) => x.venue === v);
            return (
              <td key={v} className={`r num ${v === r.chosen ? 'accent' : ''}`}>
                {q?.complete ? fmtPrice(q.effectivePrice, 2) : <span className="muted">partial</span>}
              </td>
            );
          })}
          {/* An order the venue refused traded nothing, so it saved nothing. */}
          <td className="r num accent">{r.status === 'rejected' ? <span className="muted">—</span> : fmtBps(r.saved_bps, 2)}</td>
        </tr>
      ))}
    </Table>
  );
}

/** Each cell carries its column's name as data-label: on phones a row becomes a card with the name over every value. */
export const labelCells = (head: string[], rows: ReactNode) =>
  Children.map(rows, (tr) =>
    isValidElement<{ children?: ReactNode }>(tr)
      ? cloneElement(tr, undefined, Children.map(tr.props.children, (td, i) => (isValidElement(td) ? cloneElement(td as ReactElement<{ 'data-label'?: string }>, { 'data-label': head[i] ?? '' }) : td)))
      : tr,
  );

export function Table({ head, right, empty, children, className }: { head: string[]; right: number[]; empty: string | null; children: ReactNode; className?: string }) {
  return (
    <table className={`tbl${className ? ` ${className}` : ''}`}>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i} className={right.includes(i) ? 'r' : ''}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {empty ? (
          <tr>
            <td colSpan={head.length} className="empty-row">
              {empty}
            </td>
          </tr>
        ) : (
          labelCells(head, children)
        )}
      </tbody>
    </table>
  );
}

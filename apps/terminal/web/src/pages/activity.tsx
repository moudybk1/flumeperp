// Activity: every order, fill (including trades made outside Flume), routing decision and event.
import { useState } from 'react';
import { fmtDateTime, fmtPrice, fmtSize, fmtUsd, fmtUsdFine, shortAddr, usePoll, VENUE_NAMES, type EventRow, type FillRow, type OrderRow, type RouteRow, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge, Card, Tabs } from '../ui.tsx';
import { RoutesTable, Table, useSaved } from '../panels/activity.tsx';

type Tab = 'orders' | 'fills' | 'routes' | 'events';

export function ActivityPage() {
  const { bump } = useApp();
  const [tab, setTab] = useState<Tab>('routes');
  const orders = usePoll<OrderRow[]>(tab === 'orders' ? '/orders?limit=100' : null, 10_000, bump) ?? [];
  const fills = usePoll<FillRow[]>(tab === 'fills' ? '/fills?limit=100' : null, 10_000, bump) ?? [];
  const routes = usePoll<RouteRow[]>(tab === 'routes' ? '/routes?limit=100' : null, 10_000, bump) ?? [];
  const events = usePoll<EventRow[]>(tab === 'events' ? '/events?limit=100' : null, 10_000, bump) ?? [];
  const saved = useSaved();

  return (
    <div className="page">
      <header className="page-head">
        <h1>Activity</h1>
        <p>Routing decisions are Flume&apos;s proof: each keeps both venues&apos; all-in prices and the bps the order saved.</p>
      </header>
      {saved && (
        <div className="saved-strip">
          <div>
            <span>Saved by routing</span>
            <b className="num">{fmtUsdFine(saved.usd)}</b>
          </div>
          <div>
            <span>Orders sent to the cheaper venue</span>
            <b className="num">{saved.orders}</b>
          </div>
          <p>Against the other venue&apos;s all-in price, fees included{saved.capped ? ', over your last 500 routed orders' : ''}.</p>
        </div>
      )}
      <Card className="card-flush">
        <Tabs
          label="History"
          tabs={[
            { id: 'routes', label: 'Routing decisions' },
            { id: 'orders', label: 'Orders' },
            { id: 'fills', label: 'Fills' },
            { id: 'events', label: 'Events' },
          ]}
          value={tab}
          onChange={setTab}
        />
        <div className="pbody tall">
          {tab === 'routes' && <RoutesTable routes={routes} />}
          {tab === 'orders' && (
            <Table head={['When (UTC)', 'Source', 'Venue', 'Market', 'Side', 'Size', 'Type', 'Status']} right={[5]} empty={orders.length ? null : 'No orders yet.'}>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="num dim">{fmtDateTime(o.created_at)}</td>
                  <td>{o.source}</td>
                  <td>{VENUE_NAMES[o.venue]}</td>
                  <td className="title">{o.sym}-PERP</td>
                  <td className={o.side === 'buy' ? 'up' : 'down'}>{o.side === 'buy' ? 'Buy' : 'Sell'}</td>
                  <td className="r num">{fmtSize(o.size)}</td>
                  <td>
                    {o.kind}
                    {o.price ? ` @ ${fmtPrice(o.price)}` : ''}
                    {o.reduce_only ? ' · reduce' : ''}
                  </td>
                  <td className="wide">
                    <Badge tone={o.status === 'rejected' ? 'bad' : o.status === 'filled' ? 'ok' : o.status === 'resting' ? 'cyan' : undefined}>{o.status}</Badge>
                    {o.error && <span className="muted"> {o.error}</span>}
                  </td>
                </tr>
              ))}
            </Table>
          )}
          {tab === 'fills' && (
            <Table head={['When (UTC)', 'Venue', 'Market', 'Side', 'Size', 'Price', 'Fee', 'Liquidity']} right={[4, 5, 6]} empty={fills.length ? null : 'No fills yet.'}>
              {fills.map((f) => (
                <tr key={f.id}>
                  <td className="num dim">{fmtDateTime(f.ts)}</td>
                  <td>
                    {VENUE_NAMES[f.venue]} {f.external ? <Badge>Outside Flume</Badge> : null}
                  </td>
                  <td className="title">{f.sym}-PERP</td>
                  <td className={f.side === 'buy' ? 'up' : 'down'}>{f.side === 'buy' ? 'Buy' : 'Sell'}</td>
                  <td className="r num">{fmtSize(f.size)}</td>
                  <td className="r num">{fmtPrice(f.price, 2)}</td>
                  <td className="r num">{fmtUsd(f.fee)}</td>
                  <td className="dim">{f.liquidity ?? '—'}</td>
                </tr>
              ))}
            </Table>
          )}
          {tab === 'events' && (
            <Table head={['When (UTC)', 'Kind', 'Detail']} right={[]} empty={events.length ? null : 'No events yet.'}>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="num dim">{fmtDateTime(e.at)}</td>
                  <td className="title">{e.kind.replace(/_/g, ' ')}</td>
                  <td className="dim wrap">{eventLine(e)}</td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </Card>
    </div>
  );
}

const SOURCE: Record<string, string> = { manual: 'Manual', twap: 'TWAP', pair: 'Pair', agent: 'Agent', kill: 'Kill' };

/** One readable line per event. Alerts (Kill, venue down, lost leg, stuck close) carry their own sentence. */
function eventLine({ kind, detail }: EventRow): string {
  const d = detail as Record<string, any>;
  if (typeof d.text === 'string') return d.text;
  const venue = VENUE_NAMES[d.venue as Venue] ?? d.venue;
  switch (kind) {
    case 'order':
      return `${SOURCE[d.source] ?? d.source} ${d.side} ${fmtSize(d.size)} ${d.sym} on ${venue}: ${d.status}${d.error ? `. ${d.error}` : '.'}`;
    case 'resumed':
      return 'Trading resumed.';
    case 'loss_warning':
      return `Today's loss reached ${fmtUsd(d.lossUsd)} of the ${fmtUsd(d.limitUsd)} daily limit.`;
    case 'plan_ended':
      return `Plan #${d.id} ended: ${String(d.outcome).replace(/_/g, ' ')}.`;
    case 'pair_opened':
      return `Pair #${d.id} opened on ${d.sym}: long ${VENUE_NAMES[d.longVenue as Venue]}, short ${VENUE_NAMES[d.shortVenue as Venue]}, ${fmtUsd(d.notionalUsd)}.`;
    case 'signed_in':
      return `Signed in as ${shortAddr(d.wallet)}.`;
    case 'signed_out':
      return 'Signed out.';
    case 'venue_key_added':
      return `${venue} agent key added (${shortAddr(d.pubkey)}).`;
    case 'venue_key_removed':
      return `${venue} agent key removed.`;
    case 'venue_key_refused':
      return `${venue} refused the agent key: ${d.reason}`;
    case 'builder_approved':
      return `Builder fee approved on Pacifica, up to ${(Number(d.maxFeeRate) * 10_000).toFixed(1)} bps.`;
    case 'delegation_signed':
      return `Phoenix delegate appointed (${shortAddr(d.delegate)}).`;
    case 'delegation_revoked':
      return `Phoenix delegation revoked (${shortAddr(d.delegate)}).`;
    case 'delegate_sol_not_returned':
      return `The Phoenix delegate's SOL was not returned: ${d.error}`;
  }
  return Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') || '—';
}

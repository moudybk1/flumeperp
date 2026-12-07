// Activity: every order, fill (including trades made outside Flume), routing decision and event.
import { useState } from 'react';
import { fmtDateTime, fmtPrice, fmtSize, fmtUsd, usePoll, VENUE_NAMES, type EventRow, type FillRow, type OrderRow, type RouteRow } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge, Card, Tabs } from '../ui.tsx';
import { RoutesTable, Table } from '../panels/activity.tsx';

type Tab = 'orders' | 'fills' | 'routes' | 'events';

export function ActivityPage() {
  const { bump } = useApp();
  const [tab, setTab] = useState<Tab>('routes');
  const orders = usePoll<OrderRow[]>(tab === 'orders' ? '/orders?limit=100' : null, 10_000, bump) ?? [];
  const fills = usePoll<FillRow[]>(tab === 'fills' ? '/fills?limit=100' : null, 10_000, bump) ?? [];
  const routes = usePoll<RouteRow[]>(tab === 'routes' ? '/routes?limit=100' : null, 10_000, bump) ?? [];
  const events = usePoll<EventRow[]>(tab === 'events' ? '/events?limit=100' : null, 10_000, bump) ?? [];

  return (
    <div className="page">
      <header className="page-head">
        <h1>Activity</h1>
        <p>Routing decisions are Flume&apos;s proof: each keeps both venues&apos; all-in prices and the bps the order saved.</p>
      </header>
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
            <Table head={['When', 'Source', 'Venue', 'Market', 'Side', 'Size', 'Type', 'Status']} right={[5]} empty={orders.length ? null : 'No orders yet.'}>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="num dim">{fmtDateTime(o.created_at)}</td>
                  <td>{o.source}</td>
                  <td>{VENUE_NAMES[o.venue]}</td>
                  <td>{o.sym}-PERP</td>
                  <td className={o.side === 'buy' ? 'up' : 'down'}>{o.side === 'buy' ? 'Buy' : 'Sell'}</td>
                  <td className="r num">{fmtSize(o.size)}</td>
                  <td>
                    {o.kind}
                    {o.price ? ` @ ${fmtPrice(o.price)}` : ''}
                    {o.reduce_only ? ' · reduce' : ''}
                  </td>
                  <td>
                    <Badge tone={o.status === 'rejected' ? 'bad' : o.status === 'filled' ? 'ok' : o.status === 'resting' ? 'cyan' : undefined}>{o.status}</Badge>
                    {o.error && <span className="muted"> {o.error}</span>}
                  </td>
                </tr>
              ))}
            </Table>
          )}
          {tab === 'fills' && (
            <Table head={['When', 'Venue', 'Market', 'Side', 'Size', 'Price', 'Fee', 'Liquidity']} right={[4, 5, 6]} empty={fills.length ? null : 'No fills yet.'}>
              {fills.map((f) => (
                <tr key={f.id}>
                  <td className="num dim">{fmtDateTime(f.ts)}</td>
                  <td>
                    {VENUE_NAMES[f.venue]} {f.external ? <Badge>Outside Flume</Badge> : null}
                  </td>
                  <td>{f.sym}-PERP</td>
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
            <Table head={['When', 'Kind', 'Detail']} right={[]} empty={events.length ? null : 'No events yet.'}>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="num dim">{fmtDateTime(e.at)}</td>
                  <td>{e.kind.replace(/_/g, ' ')}</td>
                  <td className="num dim wrap">{JSON.stringify(e.detail)}</td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </Card>
    </div>
  );
}

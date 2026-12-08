// TWAP: equal USD slices over a duration, every slice routed to the cheaper venue (or one venue). Set up in a wizard
// like Agentic Trade's: the market read, buy or sell, the order, review.
import { useState } from 'react';
import { fmtDateTime, fmtPrice, fmtSize, fmtUsd, VENUE_NAMES, VENUES, type PlanView, type Side, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge, Field } from '../ui.tsx';
import { Choice, ChoiceCards, Heading, hours, LeverageField, Line, MarketStep, MoneyField, num, onLotText, ReadNote, ReviewStep, SettingsStep, usePlanLeverage, usePlanLimits, useSetupMarket, useStart, venueOptions, Wizard, withTrend } from './setup.tsx';

const STEPS = ['Market', 'Direction', 'Order', 'Review'];
const DURATIONS = [5, 15, 30, 60, 120, 240];
/** About one slice a minute. */
/** About one slice a minute, and never a slice under the venues' $10 minimum order. */
const autoSlices = (min: number, usd: number) => Math.max(1, Math.min(200, Math.max(2, Math.round(min)), Math.floor(usd / 10) || 1));
const fmtEvery = (sec: number) => (sec >= 60 ? `${+(sec / 60).toFixed(1)} min` : `${Math.round(sec)} s`);

export function TwapSetup() {
  const { account } = useApp();
  const s = useSetupMarket();
  const { sym, read, m, price } = s;
  const [side, setSide] = useState<Side | null>(null);
  const [total, setTotal] = useState('500');
  const [duration, setDuration] = useState('30');
  const [slices, setSlices] = useState('');
  const [venue, setVenue] = useState<Venue | 'auto'>('auto');
  const [step, setStep] = useState(0);
  const run = useStart('/plans/twap', `TWAP started: ${side} ${fmtUsd(num(total))} of ${sym}.`);

  const totalN = num(total);
  const durationN = Number(duration);
  const lim = usePlanLimits(sym, m);
  const lotVenues = venue === 'auto' ? VENUES : [venue];
  let auto = autoSlices(durationN, totalN);
  while (auto > 1 && lim.onLot(totalN / auto, lotVenues) < 10) auto--; // a $10 slice floors under $10 on the lot
  const slicesN = slices.trim() === '' ? auto : num(slices);
  const sliceUsd = totalN / slicesN;
  const maxOrder = account?.settings.maxOrderUsd ?? null;
  const sliceLot = lim.onLot(sliceUsd, lotVenues);
  const { lev, setLev, free, short } = usePlanLeverage();
  // Routed slices go to the cheaper venue, whatever its margin, so they can all land on one: the emptier one decides.
  const freeUsd = free(venue === 'auto' ? undefined : [venue]);
  const problems = {
    total: !(totalN >= 10)
      ? 'At least $10.'
      : lim.room !== null && totalN > lim.room ? `Your max position of ${fmtUsd(lim.maxPosition)} in ${sym} on the Risk page leaves ${fmtUsd(lim.room)}: later slices would be refused.`
      : short(totalN / lev, freeUsd),
    slices: !(Number.isInteger(slicesN) && slicesN >= 1 && slicesN <= 200)
      ? 'A whole number from 1 to 200.'
      : sliceLot < 10 ? `Each slice is ${onLotText(sliceUsd, sliceLot)}, under the venues' $10 minimum order. Use fewer slices.`
      : lim.maxOrder !== null && sliceUsd > lim.maxOrder ? `Each slice is ${fmtUsd(sliceUsd)}: with slippage it can pass your max order of ${fmtUsd(maxOrder)} on the Risk page. Use more slices.` : null,
  };
  const ok = !problems.total && !problems.slices;
  const reachable = !side ? 1 : !ok ? 2 : 3;
  const current = Math.min(step, reachable);
  const buy = side === 'buy';
  const taker = Math.max(0, ...(m?.venues.map((v) => v.takerFeeBps ?? 0) ?? [0]));
  const fees = Number.isFinite(totalN) ? fmtUsd((totalN * taker) / 10_000) : '—';
  const venueLabel = venue === 'auto' ? 'Best price per slice' : `${VENUE_NAMES[venue]} only`;
  const pace = slicesN > 1 ? `${slicesN} × ${fmtUsd(sliceUsd)}, one every ${fmtEvery((durationN * 60) / (slicesN - 1))}` : `one order of ${fmtUsd(totalN)}, now`;
  const size = price && totalN > 0 ? `≈ ${fmtSize(totalN / price)} ${sym}` : null;

  return (
    <Wizard title="TWAP" steps={STEPS} current={current} reachable={reachable} onStep={setStep}>
      {current === 0 && (
        <MarketStep
          s={s}
          intro={`Pick a market. Flume reads its D1, H4 and H1 trends and ${s.read?.source === 'model' ? 'the AI sums' : 'its rules sum'} them up, then you set up the TWAP.`}
          meaning={(r) => (r.market === 'mixed' ? 'For a TWAP: no clear trend on D1 and H4 to lean on either way.' : `For a TWAP: a ${r.market === 'bullish' ? 'buy' : 'sell'} goes with D1 and H4; the other side goes against them.`)}
          next={() => setStep(1)}
        />
      )}

      {current === 1 && (
        <>
          <Heading title="Buy or Sell?">A TWAP builds a position in slices over time, so one large order does not walk a thin book. Pick the side to build.</Heading>
          <ReadNote sym={sym} read={read} />
          <ChoiceCards
            value={side}
            onPick={(v) => (setSide(v), setStep(2))}
            options={(['buy', 'sell'] as const).map((v) => ({
              id: v,
              tone: v === 'buy' ? 'long' : 'short',
              title: v === 'buy' ? 'Buy (Long)' : 'Sell (Short)',
              text: v === 'buy' ? 'Profits when the price rises. Buys to open, sells to close.' : 'Profits when the price falls. Sells to open, buys back to close.',
              tag: read && read.market !== 'mixed' && <Badge tone={withTrend(v === 'buy', read) ? 'ok' : 'warn'}>{withTrend(v === 'buy', read) ? 'With D1 and H4' : 'Against D1 and H4'}</Badge>,
            }))}
          />
        </>
      )}

      {current === 2 && side && (
        <SettingsStep
          title="The Order"
          intro={`How much to ${buy ? 'buy' : 'sell'}, over how long, and where each slice goes.`}
          aside={
            <b className={buy ? 'up' : 'down'}>
              {buy ? 'Buy' : 'Sell'} {sym}
            </b>
          }
          s={s}
          onMarket={() => setStep(0)}
          ok={ok}
          onReview={() => setStep(3)}
          settings={
            <>
              <MoneyField label="Total (USD)" value={total} onChange={setTotal} base={account?.equityUsd ?? null} shares={[0.1, 0.25, 0.5]} shareLabel="Share of equity" error={problems.total} hint={size ?? undefined} />
              <LeverageField value={lev} onChange={setLev} note={`The whole position needs about ${Number.isFinite(totalN) ? fmtUsd(totalN / lev) : '—'} of margin. This TWAP's slices use ${lev}x; your manual orders keep their own.`} />
              <Choice label="Duration" note="The first slice goes at once, the rest evenly over the duration." options={DURATIONS.map((d) => ({ id: String(d), label: hours(d / 60) }))} value={duration} onChange={setDuration} />
              <Field label="Slices" error={problems.slices} hint={slices.trim() === '' ? `Auto: about one a minute (${auto}).` : undefined}>
                <input className="input num" inputMode="numeric" placeholder={`Auto (${autoSlices(durationN, totalN)})`} value={slices} onChange={(e) => setSlices(e.target.value)} />
              </Field>
              <Choice label="Venue" className="venue-seg" note="Best price prices every slice on both venues, fees included, and sends it to the cheaper one." options={venueOptions('slice')} value={venue} onChange={setVenue} />
            </>
          }
          summary={
            <>
              <Line k="Equity" v={fmtUsd(account?.equityUsd)} />
              <Line k="Side" v={buy ? 'Buy' : 'Sell'} tone={buy ? 'up' : 'down'} />
              <Line k="Total" v={Number.isFinite(totalN) ? fmtUsd(totalN) : '—'} />
              <Line k="Size" v={size ?? '—'} />
              <Line k="Leverage" v={`${lev}x`} />
              <Line k="Margin" v={Number.isFinite(totalN) ? fmtUsd(totalN / lev) : '—'} />
              <Line k="Slices" v={ok ? pace : '—'} />
              <Line k="Finishes in" v={hours(durationN / 60)} />
              <Line k="Venue" v={venueLabel} />
              <Line k="Fees, at most" v={fees} />
            </>
          }
          note="Each slice is a market order through your risk limits. A refused slice is shown on the plan and the next one still goes. The position stays open when the TWAP ends: close it on the Trade page."
        />
      )}

      {current === 3 && side && (
        <ReviewStep
          run={run}
          label="Start TWAP"
          onEdit={() => setStep(2)}
          onStart={() => run.start({ sym, side, venue, notionalUsd: totalN, slices: slicesN, durationMin: durationN, leverage: lev })}
          intro={`Flume ${buy ? 'buys' : 'sells'} ${fmtUsd(totalN)} of ${sym} in ${slicesN} slices over ${hours(durationN / 60)}, each slice ${venue === 'auto' ? 'routed to the cheaper venue' : `on ${VENUE_NAMES[venue]}`}. You can cancel it from the Agentic page at any time.`}
          rows={[
            ['Market', `${sym}, ${buy ? 'buy' : 'sell'}`],
            ['Total', `${fmtUsd(totalN)}${size ? ` ${size}` : ''}`],
            ['Leverage', `${lev}x, ${fmtUsd(totalN / lev)} margin`],
            ['Slices', pace],
            ['Duration', hours(durationN / 60)],
            ['Venue', venueLabel],
            ['Fees, at most', fees],
          ]}
        />
      )}
    </Wizard>
  );
}

export function TwapCard({ p, busy, onCancel }: { p: PlanView; busy: boolean; onCancel: () => void }) {
  const st = p.state;
  const progress = (st.slicesDone / p.input.slices) * 100;
  const done = p.status === 'done';
  return (
    <article className="plan">
      <header>
        <b>
          #{p.id} · {p.input.side === 'buy' ? 'Buy' : 'Sell'} {fmtUsd(p.input.notionalUsd)} {p.sym}-PERP
        </b>
        <Badge tone={done ? (p.outcome === 'completed' ? 'ok' : p.outcome === 'cancelled' ? undefined : 'bad') : 'cyan'}>{done ? p.outcome : 'running'}</Badge>
        <span className="muted">{fmtDateTime(p.createdAt)} UTC</span>
      </header>
      <div className="meter big" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${progress}%` }} />
      </div>
      <div className="stats-strip">
        <div>
          <span>Slices</span>
          <b className="num">
            {st.slicesDone} / {p.input.slices}
          </b>
        </div>
        <div>
          <span>Sent</span>
          <b className="num">{fmtUsd(st.sentUsd)}</b>
        </div>
        <div>
          <span>Filled</span>
          <b className="num">
            {fmtSize(st.filled)} {p.sym}
          </b>
        </div>
        <div>
          <span>Avg price</span>
          <b className="num">{st.filled ? fmtPrice(st.cost / st.filled, 2) : '—'}</b>
        </div>
        <div>
          <span>Venue</span>
          <b>{p.input.venue === 'auto' ? 'Routed' : VENUE_NAMES[p.input.venue as Venue]}</b>
        </div>
        <div>
          <span>Leverage</span>
          <b className="num">{p.input.leverage ? `${p.input.leverage}x` : 'Account'}</b>
        </div>
      </div>
      {st.errors.length > 0 && (
        <ul className="errors">
          {st.errors.slice(-2).map((e: string, i: number) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      )}
      {!done && (
        <button type="button" className="mini-btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      )}
    </article>
  );
}

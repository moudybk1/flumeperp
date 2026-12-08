// Delta-neutral pairs: long on the venue where funding is lower, short where it is higher, opened in matched slices,
// one stop loss for both legs (Blueprint §11.5). Set up in a wizard: the market and its funding, which way round,
// size and risk, review.
import { useState } from 'react';
import { fmtDateTime, fmtFunding, fmtPrice, fmtSize, fmtUsd, fmtUsdFine, VENUE_NAMES, VENUES, type PlanView, type Venue } from '../api.ts';
import { useApp } from '../store.tsx';
import { Badge } from '../ui.tsx';
import { labelCells } from '../panels/activity.tsx';
import { Choice, ChoiceCards, Heading, LeverageField, Line, MarketStep, MoneyField, num, onLotText, ReadNote, ReviewStep, SettingsStep, usePlanLeverage, usePlanLimits, useSetupMarket, useStart, Wizard } from './setup.tsx';

const OUTCOME_TONE: Record<string, 'ok' | 'warn' | 'bad' | undefined> = { closed: 'ok', take_profit: 'ok', stop_loss: 'warn', leg_failed: 'bad', leg_lost: 'bad', close_incomplete: 'bad', killed: 'bad' };
const STEPS = ['Market', 'Legs', 'Size and Risk', 'Review'];
const other = (v: Venue): Venue => (v === 'pacifica' ? 'phoenix' : 'pacifica');
const apr = (gap: number | null) => (gap === null ? '—' : `${(gap * 24 * 365 * 100).toFixed(2)}%`);

export function PairSetup() {
  const { account } = useApp();
  const s = useSetupMarket();
  const { sym, read, m, price } = s;
  const [longVenue, setLong] = useState<Venue | null>(null);
  const [perLeg, setPerLeg] = useState('100');
  const [slices, setSlices] = useState('4');
  const [every, setEvery] = useState('10');
  const [stop, setStop] = useState('5');
  const [tp, setTp] = useState('');
  const [step, setStep] = useState(0);
  const shortVenue = longVenue && other(longVenue);
  const run = useStart('/plans/pair', `Opening a pair on ${sym}: long on ${longVenue && VENUE_NAMES[longVenue]}, short on ${shortVenue && VENUE_NAMES[shortVenue]}.`);

  const rate = (v: Venue) => m?.venues.find((x) => x.venue === v)?.fundingHourly ?? null;
  /** What a pair long on `lv` earns per hour, as a share of each leg (negative: it pays). */
  const gapFor = (lv: Venue) => {
    const a = rate(other(lv));
    const b = rate(lv);
    return a !== null && b !== null ? a - b : null;
  };
  const best = m?.funding?.longVenue ?? null;
  const perLegN = num(perLeg);
  const slicesN = Number(slices);
  const stopN = num(stop);
  const tpN = tp.trim() === '' ? 0 : num(tp);
  const maxOrder = account?.settings.maxOrderUsd ?? null;
  const missing = VENUES.filter((v) => account && account.venues.find((x) => x.venue === v)?.state !== 'connected');
  const { lev: leverage, setLev, free, short } = usePlanLeverage();
  const lim = usePlanLimits(sym, m);
  const slice = perLegN / slicesN;
  const sliceLot = lim.onLot(slice, VENUES); // both legs trade the same size, on the coarser venue's lot
  const problems = {
    perLeg: !(perLegN >= 10)
      ? 'At least $10 a leg.'
      : sliceLot < 10
        ? `Each slice is ${onLotText(slice, sliceLot)} a leg, under the venues' $10 minimum order. Use fewer slices or a bigger size.`
      : lim.maxOrder !== null && slice > lim.maxOrder
        ? `Each slice is ${fmtUsd(slice)} a leg: with slippage it can pass your max order of ${fmtUsd(maxOrder)} on the Risk page. Use more slices.`
      : lim.room !== null && 2 * perLegN > lim.room
        ? `Both legs count toward your max position of ${fmtUsd(lim.maxPosition)} in ${sym} on the Risk page: ${fmtUsd(2 * perLegN)} where ${fmtUsd(lim.room)} is left.`
        : short(perLegN / leverage, free()), // one leg on each venue: the emptier one decides
    stop: !(stopN >= 0.5) ? 'At least $0.50.' : null,
    tp: !(tpN >= 0) ? 'Zero or more; empty is off.' : null,
  };
  const ok = !problems.perLeg && !problems.stop && !problems.tp && missing.length === 0;
  const reachable = !longVenue ? 1 : !ok ? 2 : 3;
  const current = Math.min(step, reachable);
  const gap = longVenue && gapFor(longVenue);
  const taker = Math.max(0, ...(m?.venues.map((v) => v.takerFeeBps ?? 0) ?? [0]));
  const legs = longVenue && shortVenue ? `long ${VENUE_NAMES[longVenue]}, short ${VENUE_NAMES[shortVenue]}` : '—';
  const pace = `${slicesN} × ${fmtUsd(perLegN / slicesN)} a leg, every ${every} s`;
  const earns = gap === null || gap === undefined || !Number.isFinite(perLegN) ? '—' : `${fmtUsdFine(perLegN * gap * 24)} / day`;
  const fees = Number.isFinite(perLegN) ? fmtUsd((perLegN * 2 * 2 * taker) / 10_000) : '—';

  return (
    <Wizard title="Delta-neutral" steps={STEPS} current={current} reachable={reachable} onStep={setStep}>
      {current === 0 && (
        <MarketStep
          s={s}
          intro="Pick a market. A pair earns the funding gap between the venues, so its funding matters most; the market read shows what the price is doing meanwhile."
          meaning={() => 'For a pair: both sides are held, so the trend matters less than the funding gap below.'}
          next={() => setStep(1)}
        >
          <div className="stats-strip" aria-label="Funding now">
            {VENUES.map((v) => (
              <div key={v}>
                <span>{VENUE_NAMES[v]} funding / h</span>
                <b className="num">{fmtFunding(rate(v))}</b>
              </div>
            ))}
            <div>
              <span>Gap / day</span>
              <b className="num">{fmtFunding(m?.funding ? m.funding.hourly * 24 : null)}</b>
            </div>
            <div>
              <span>APR</span>
              <b className="num up">{apr(m?.funding?.hourly ?? null)}</b>
            </div>
          </div>
        </MarketStep>
      )}

      {current === 1 && (
        <>
          <Heading title="Which way round?">
            A pair holds the same size long on one venue and short on the other, so price moves cancel out. It earns when the short leg&apos;s venue pays more funding than the long leg&apos;s.
          </Heading>
          <ReadNote
            sym={sym}
            read={read}
            title="Recommendation"
            headline={
              best
                ? `Funding now: Pacifica ${fmtFunding(rate('pacifica'))} / h, Phoenix ${fmtFunding(rate('phoenix'))} / h. Long on ${VENUE_NAMES[best]} and short on ${VENUE_NAMES[other(best)]} earns about ${apr(gapFor(best))} a year on each leg; the other way round pays it.`
                : "Waiting for both venues' funding rates."
            }
          />
          <ChoiceCards
            value={longVenue}
            onPick={(v) => (setLong(v), setStep(2))}
            options={VENUES.map((v) => {
              const g = gapFor(v);
              return {
                id: v,
                tone: g !== null && g < 0 ? 'short' : 'long',
                icon: '⇄',
                title: `Long ${VENUE_NAMES[v]} · Short ${VENUE_NAMES[other(v)]}`,
                text: g === null ? 'Waiting for funding rates.' : `${g >= 0 ? 'Earns' : 'Pays'} about ${fmtUsdFine(Math.abs(1000 * 24 * g))} a day per $1,000 a leg, ${apr(Math.abs(g))} a year.`,
                tag: g !== null && <Badge tone={g > 0 ? 'ok' : 'warn'}>{g > 0 ? 'Earns funding: recommended' : 'Pays funding'}</Badge>,
              };
            })}
          />
        </>
      )}

      {current === 2 && longVenue && shortVenue && (
        <SettingsStep
          title="Size and Risk"
          intro="The size of each leg, how fast the legs are opened, and the one stop loss that closes both."
          aside={<b className="num">{legs}</b>}
          s={s}
          onMarket={() => setStep(0)}
          ok={ok}
          onReview={() => setStep(3)}
          settings={
            <>
              {missing.length > 0 && <p className="notice warn">A pair needs both venues. Connect {missing.map((v) => VENUE_NAMES[v]).join(' and ')} on the Venues page first.</p>}
              <MoneyField
                label="Per leg (USD)"
                value={perLeg}
                onChange={setPerLeg}
                base={account?.equityUsd ?? null}
                shares={[0.05, 0.1, 0.25]}
                shareLabel="Share of equity"
                error={problems.perLeg}
                hint={price && perLegN > 0 ? `≈ ${fmtSize(perLegN / price)} ${sym} on each venue` : undefined}
              />
              <LeverageField value={leverage} onChange={setLev} note={`Each leg needs about ${Number.isFinite(perLegN) ? fmtUsd(perLegN / leverage) : '—'} of margin on its venue. This pair's legs use ${leverage}x; your manual orders keep their own.`} />
              <Choice label="Slices" note="Each slice buys on the long venue and sells on the short venue at the same time." options={['1', '2', '4', '8'].map((id) => ({ id, label: id }))} value={slices} onChange={setSlices} />
              <Choice label="Every" options={['5', '10', '30', '60'].map((id) => ({ id, label: `${id} s` }))} value={every} onChange={setEvery} />
              <MoneyField label="Stop loss (USD)" value={stop} onChange={setStop} base={perLegN > 0 ? perLegN : null} shares={[0.02, 0.05, 0.1]} shareLabel="Share of each leg" error={problems.stop} hint="Once the pair is down this much, Flume closes both legs." />
              <MoneyField
                label="Take profit (USD)"
                value={tp}
                onChange={setTp}
                base={perLegN > 0 ? perLegN : null}
                shares={[0.01, 0.02, 0.05]}
                shareLabel="Share of each leg"
                off
                error={problems.tp}
                hint={tpN > 0 ? 'Once the pair is up this much, Flume closes both legs.' : 'Off: the pair stays open until its stop or until you close it.'}
              />
            </>
          }
          summary={
            <>
              <Line k="Long leg" v={`${VENUE_NAMES[longVenue]} ${fmtFunding(rate(longVenue))} / h`} tone="up" />
              <Line k="Short leg" v={`${VENUE_NAMES[shortVenue]} ${fmtFunding(rate(shortVenue))} / h`} tone="down" />
              <Line k="Per leg" v={Number.isFinite(perLegN) ? fmtUsd(perLegN) : '—'} />
              <Line k="Earns" v={earns} tone={gap !== null && gap !== undefined && gap < 0 ? 'down' : 'up'} />
              <Line k="APR" v={apr(gap ?? null)} />
              <Line k="Margin each leg" v={Number.isFinite(perLegN) ? `${fmtUsd(perLegN / leverage)} at ${leverage}x` : '—'} />
              <Line k="Slices" v={pace} />
              <Line k="Stop loss" v={Number.isFinite(stopN) ? `−${fmtUsd(stopN)}` : '—'} tone="down" />
              <Line k="Take profit" v={tpN > 0 ? `+${fmtUsd(tpN)}` : 'Off'} tone={tpN > 0 ? 'up' : undefined} />
              <Line k="Fees in and out, at most" v={fees} />
            </>
          }
          note="Flume checks the pair's PnL every few seconds and, at the stop or the target, closes both legs with reduce-only orders. Funding rates change every hour: the pair earns this only while the gap lasts, before fees and price moves."
        />
      )}

      {current === 3 && longVenue && shortVenue && (
        <ReviewStep
          run={run}
          label="Open Pair"
          onEdit={() => setStep(2)}
          onStart={() => run.start({ sym, longVenue, shortVenue, notionalUsd: perLegN, slices: slicesN, intervalSec: Number(every), stopLossUsd: stopN, takeProfitUsd: tpN, leverage })}
          intro={`Flume opens ${fmtUsd(perLegN)} long on ${VENUE_NAMES[longVenue]} and ${fmtUsd(perLegN)} short on ${VENUE_NAMES[shortVenue]} in ${slicesN} matched slices, then holds both until the pair is down ${fmtUsd(stopN)}${tpN > 0 ? ` or up ${fmtUsd(tpN)}` : ''}, or you close it from the Agentic page.`}
          rows={[
            ['Market', `${sym}, ${legs}`],
            ['Per leg', `${fmtUsd(perLegN)}${price ? ` ≈ ${fmtSize(perLegN / price)} ${sym}` : ''}`],
            ['Leverage', `${leverage}x, ${fmtUsd(perLegN / leverage)} margin each leg`],
            ['Earns now', earns],
            ['Slices', pace],
            ['Stop loss', `−${fmtUsd(stopN)}`],
            ['Take profit', tpN > 0 ? `+${fmtUsd(tpN)}` : 'Off'],
          ]}
        />
      )}
    </Wizard>
  );
}

export function PairCard({ p, busy, onClose }: { p: PlanView; busy: boolean; onClose: () => void }) {
  const st = p.state;
  const legs = [st.legs.long, st.legs.short] as { venue: Venue; side: string; sent: number; filled: number; closed: number; cost: number; fees: number }[];
  const net = (st.legs.long.filled - st.legs.long.closed) - (st.legs.short.filled - st.legs.short.closed);
  const gross = Math.max(st.legs.long.filled - st.legs.long.closed, st.legs.short.filled - st.legs.short.closed, 1e-12);
  const exposure = Math.abs(net) / gross * 100;
  const done = p.status === 'done';
  return (
    <article className="plan">
      <header>
        <b>
          #{p.id} · {p.sym}-PERP
        </b>
        <Badge tone={done ? OUTCOME_TONE[p.outcome ?? ''] : p.status === 'open' ? 'ok' : 'cyan'}>{done ? p.outcome?.replace('_', ' ') : st.phase}</Badge>
        <span className="muted">{fmtDateTime(p.createdAt)} UTC</span>
      </header>
      <table className="tbl">
        <thead>
          <tr>
            <th>Leg</th>
            <th className="r">Sent</th>
            <th className="r">Filled</th>
            <th className="r">Avg entry</th>
            <th className="r">Fees</th>
          </tr>
        </thead>
        <tbody>
          {labelCells(
            ['Leg', 'Sent', 'Filled', 'Avg entry', 'Fees'],
            legs.map((l) => (
              <tr key={l.side}>
                <td className={l.side === 'buy' ? 'up' : 'down'}>
                  {l.side === 'buy' ? 'Long' : 'Short'} · {VENUE_NAMES[l.venue]}
                </td>
                <td className="r num">{fmtSize(l.sent)}</td>
                <td className="r num">{fmtSize(l.filled)}</td>
                <td className="r num">{l.filled ? fmtPrice(l.cost / l.filled, 1) : '—'}</td>
                <td className="r num">{fmtUsd(l.fees)}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
      <div className="stats-strip">
        <div>
          <span>Slices</span>
          <b className="num">
            {st.slicesDone}/{p.input.slices}
          </b>
        </div>
        <div>
          <span>Net exposure</span>
          <b className={`num ${exposure > 5 ? 'warn' : ''}`}>{exposure.toFixed(1)}%</b>
        </div>
        <div>
          <span>PnL</span>
          <b className={`num ${st.pnlUsd >= 0 ? 'up' : 'down'}`}>{fmtUsd(st.pnlUsd)}</b>
        </div>
        <div>
          <span>Funding / h</span>
          <b className="num">{fmtUsdFine(st.fundingHourlyUsd)}</b>
        </div>
        <div>
          <span>Stop</span>
          <b className="num">−{fmtUsd(p.input.stopLossUsd)}</b>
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
      {!done && st.phase !== 'closing' && (
        <button type="button" className="mini-btn" disabled={busy} onClick={onClose}>
          Close both legs
        </button>
      )}
    </article>
  );
}

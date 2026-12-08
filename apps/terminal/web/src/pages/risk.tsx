// Risk: the Kill and Resume, today's loss against the daily limit, and the user's limits (clamped to
// the server's caps). Every opening order clears these; closing orders are never blocked.
import { useEffect, useState, type ChangeEvent } from 'react';
import { api, ApiError, fmtDateTime, fmtUsd, type Account } from '../api.ts';
import { useApp } from '../store.tsx';
import { Card, confirmAction, Field, KillButton, killAsk, LevPicks } from '../ui.tsx';

export function RiskPage() {
  const { account, config, me, plans, toast, setAccount } = useApp();
  const s = account?.settings;
  const [form, setForm] = useState({ maxOrderUsd: '', maxPositionUsd: '', dailyLossUsd: '', leverage: '', slippageBps: '' });
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (s && !form.maxOrderUsd) setForm({ maxOrderUsd: String(s.maxOrderUsd), maxPositionUsd: String(s.maxPositionUsd), dailyLossUsd: String(s.dailyLossUsd), leverage: String(s.leverage), slippageBps: String(s.slippageBps) });
    // fill once from the account; afterwards the form is the user's
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!s]);
  const set = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const day = account?.day;
  const pct = day && day.limitUsd ? Math.min(100, (day.lossUsd / day.limitUsd) * 100) : 0;
  const killed = account?.killed;

  async function save() {
    // A daily limit at or under today's loss Kills at the next check (within seconds): say so first.
    const limit = Math.min(Number(form.dailyLossUsd), config?.caps.dailyLossUsd ?? Infinity);
    if (
      day &&
      day.lossUsd > 0 &&
      !killed &&
      limit <= day.lossUsd &&
      !(await confirmAction({
        tone: 'danger',
        title: 'Save a limit under today’s loss?',
        body: (
          <p>
            Today&apos;s loss is already <b>{fmtUsd(day.lossUsd)}</b>. A daily limit of <b>{fmtUsd(limit)}</b> Kills trading within seconds: every
            order is cancelled and every position closed.
          </p>
        ),
        confirm: 'Save anyway',
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      // As typed: the server checks them, so a blank field is refused instead of sent as 0.
      const saved = await api<Account['settings']>('/settings', Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()])));
      setForm({ maxOrderUsd: String(saved.maxOrderUsd), maxPositionUsd: String(saved.maxPositionUsd), dailyLossUsd: String(saved.dailyLossUsd), leverage: String(saved.leverage), slippageBps: String(saved.slippageBps) });
      toast('Limits saved.');
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }
  const [killing, setKilling] = useState(false);
  async function kill() {
    if (!(await confirmAction(killAsk(account, plans, config?.mode)))) return;
    setKilling(true);
    try {
      await api('/kill', {});
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setKilling(false);
    }
  }
  async function resume() {
    try {
      setAccount(await api<Account>('/resume', {}));
      toast('Trading resumed.');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }

  const head = (
    <header className="page-head">
      <h1>Risk</h1>
      <p>One set of limits and one Kill for both venues. Every opening order clears the gate; closing orders are never blocked.</p>
    </header>
  );
  // Live has no guests: the limits and the Kill belong to a signed-in wallet.
  if (config?.mode === 'live' && me !== null && !me.wallet) {
    return (
      <div className="page">
        {head}
        <p className="notice">Sign in with your wallet first (top right) to see and set your limits.</p>
      </div>
    );
  }
  return (
    <div className="page">
      {head}
      {killed && (
        <Card className="card-bad" title="Trading is stopped">
          <div className="row between">
            <p>
              Kill: <b>{killed.reason}</b> since {fmtDateTime(killed.at)} UTC.{' '}
              {killed.pending ? <b>Positions are still open: Flume tries to close them again every 15 seconds.</b> : 'Closing orders still go out.'}
            </p>
            <button type="button" className="submit cyan narrow" onClick={resume}>
              Resume trading
            </button>
          </div>
        </Card>
      )}
      <div className="grid-2">
        <Card title="Today (UTC)" aside={<span className="muted">{day?.day}</span>}>
          <div className="stats-strip">
            <div>
              <span>Start equity</span>
              <b className="num">{fmtUsd(day?.startEquity)}</b>
            </div>
            <div>
              <span>Equity now</span>
              <b className="num">{fmtUsd(day?.equity)}</b>
            </div>
            <div>
              <span>Loss today</span>
              <b className={`num ${pct >= 70 ? 'down' : ''}`}>{fmtUsd(day?.lossUsd)}</b>
            </div>
            <div>
              <span>Daily limit</span>
              <b className="num">{fmtUsd(day?.limitUsd)}</b>
            </div>
          </div>
          <div className="meter big" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Daily loss used">
            <i style={{ width: `${pct}%` }} className={pct >= 70 ? 'hot' : ''} />
            <b style={{ left: '70%' }} title="Warning at 70%" />
          </div>
          <p className="card-foot">A warning at 70% of your daily loss limit, Kill at 100%. Deposits and withdrawals move the start, not the loss: Flume reads them from each venue's records, within 5 minutes and again before a Kill.</p>
          <div className="kill-box">
            <div>
              <b>Kill</b>
              <span className="muted">Cancels every order and closes every position on both venues, then stops new risk until you resume.</span>
            </div>
            <KillButton onClick={kill} disabled={!!killed || killing} />
          </div>
        </Card>

        <Card title="Your limits" aside={config && <span className="muted num">caps: {fmtUsd(config.caps.orderUsd)} order · {fmtUsd(config.caps.positionUsd)} position · {fmtUsd(config.caps.dailyLossUsd)} daily</span>}>
          <div className="form-grid">
            <Field label="Max per order (USD)" error={error?.field === 'maxOrderUsd' ? error.message : null}>
              <input className="input num" inputMode="decimal" value={form.maxOrderUsd} onChange={set('maxOrderUsd')} />
            </Field>
            <Field label="Max position per market (USD)" hint="Gross, across both venues" error={error?.field === 'maxPositionUsd' ? error.message : null}>
              <input className="input num" inputMode="decimal" value={form.maxPositionUsd} onChange={set('maxPositionUsd')} />
            </Field>
            <Field wide label="Daily loss limit (USD)" error={error?.field === 'dailyLossUsd' ? error.message : null}>
              <input className="input num" inputMode="decimal" value={form.dailyLossUsd} onChange={set('dailyLossUsd')} />
            </Field>
            <Field label="Leverage (1–20)" error={error?.field === 'leverage' ? error.message : null}>
              <input className="input num" inputMode="numeric" value={form.leverage} onChange={set('leverage')} />
              <LevPicks value={Number(form.leverage)} onPick={(n) => setForm({ ...form, leverage: String(n) })} />
            </Field>
            <Field label="Market order slippage (bps)" hint="1 to 300" error={error?.field === 'slippageBps' ? error.message : null}>
              <input className="input num" inputMode="numeric" value={form.slippageBps} onChange={set('slippageBps')} />
            </Field>
          </div>
          {error && !error.field && <p className="error">{error.message}</p>}
          <button type="button" className="submit cyan" disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save limits'}
          </button>
          <p className="card-foot">Values above the server&apos;s caps are saved at the cap.</p>
        </Card>
      </div>
    </div>
  );
}

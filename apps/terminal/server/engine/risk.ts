// Risk gate, Blueprint §11.2. Checks run in this order; reduce-only orders run checks 0 and 1 only,
// so a closing order is never blocked by limits or by the Kill state.
import type { Config } from '../config.ts';

/** pending: the Kill left positions open and is still being retried. */
export type Killed = { reason: string; at: number; pending?: boolean } | null;
export type Settings = { maxOrderUsd: number; maxPositionUsd: number; dailyLossUsd: number; leverage: number; slippageBps: number; killed: Killed };

export const DEFAULTS: Settings = { maxOrderUsd: 250, maxPositionUsd: 1000, dailyLossUsd: 50, leverage: 3, slippageBps: 50, killed: null };

const clampN = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : d;
  return Math.min(hi, Math.max(lo, n));
};

/** Missing fields fall back to the defaults; every value is clamped to the operator caps. */
export function clampSettings(raw: Partial<Settings>, caps: Config['caps']): Settings {
  return {
    maxOrderUsd: clampN(raw.maxOrderUsd, 1, caps.orderUsd, DEFAULTS.maxOrderUsd),
    maxPositionUsd: clampN(raw.maxPositionUsd, 1, caps.positionUsd, DEFAULTS.maxPositionUsd),
    dailyLossUsd: clampN(raw.dailyLossUsd, 1, caps.dailyLossUsd, DEFAULTS.dailyLossUsd),
    leverage: Math.round(clampN(raw.leverage, 1, 20, DEFAULTS.leverage)),
    slippageBps: Math.round(clampN(raw.slippageBps, 1, 300, DEFAULTS.slippageBps)),
    killed: raw.killed ?? null,
  };
}

export class RiskError extends Error {
  field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

export type GateInput = {
  size: number;
  notionalUsd: number;
  reduceOnly: boolean;
  bookAgeMs: number | null; // the chosen venue's book
  settings: Settings;
  lossTodayUsd: number;
  grossAfterUsd: number; // gross position in this market across both venues after the order, at mid
  sym: string;
  limitPrice?: number;
  venueMid?: number | null;
  slippageBps: number;
  availableUsd: number | null; // the chosen venue's free margin
};

const usd = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

export function gate(g: GateInput) {
  if (!(g.size > 0)) throw new RiskError('Size must be above zero.', 'size');
  if (g.bookAgeMs === null || g.bookAgeMs >= 10_000) throw new RiskError("This venue's prices are stale; Flume does not trade on old data.", 'venue');
  if (g.reduceOnly) return;
  const s = g.settings;
  if (s.killed) throw new RiskError('Trading is stopped (Kill). Resume it on the Risk page first.');
  if (g.lossTodayUsd >= s.dailyLossUsd) {
    throw new RiskError(`Today's loss limit of ${usd(s.dailyLossUsd)} USD is reached. Trading resumes tomorrow (UTC) or when you raise the limit.`);
  }
  if (g.notionalUsd > s.maxOrderUsd) throw new RiskError(`This order is ${usd(g.notionalUsd)} USD; your limit per order is ${usd(s.maxOrderUsd)} USD.`, 'size');
  if (g.grossAfterUsd > s.maxPositionUsd) {
    throw new RiskError(`This would take your ${g.sym} position to ${usd(g.grossAfterUsd)} USD; your limit is ${usd(s.maxPositionUsd)} USD.`, 'size');
  }
  if (g.limitPrice !== undefined && g.venueMid && Math.abs(g.limitPrice / g.venueMid - 1) > 0.05) {
    throw new RiskError('The limit price is more than 5% from the market. Check it.', 'price');
  }
  if (g.slippageBps > 300) throw new RiskError('Slippage above 3% is refused.', 'slippageBps');
  const need = g.notionalUsd / s.leverage;
  if (g.availableUsd !== null && need > g.availableUsd) {
    throw new RiskError(`Needs about ${usd(need)} USD of margin at ${s.leverage}x; ${usd(Math.max(0, g.availableUsd))} USD is free on that venue.`, 'size');
  }
}

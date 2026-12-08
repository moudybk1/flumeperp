// Server configuration from the environment (Infrastructure doc, §env). Paper is the default;
// live trading needs FLUME_MODE=live and ALLOW_REAL_FUNDS=yes together.
import { randomBytes, createHash } from 'node:crypto';

const env = process.env;
/** A numeric env value, or `d` when unset. Anything else is refused at startup: a NaN cap (e.g. "1,000") turns the limits off. */
const num = (name: string, d: number) => {
  const v = env[name];
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a plain number, got "${v}".`);
  return n;
};

const mode = (env.FLUME_MODE ?? 'paper') === 'live' ? 'live' : 'paper';
if (env.FLUME_MODE && !['paper', 'live'].includes(env.FLUME_MODE)) throw new Error('FLUME_MODE must be paper or live.');
if (mode === 'live' && env.ALLOW_REAL_FUNDS !== 'yes') throw new Error('Live mode trades real funds: set ALLOW_REAL_FUNDS=yes to confirm.');
if (mode === 'live' && (!env.FLUME_MASTER_KEY || !env.SESSION_SECRET)) throw new Error('Live mode needs FLUME_MASTER_KEY and SESSION_SECRET.');

const port = num('PORT', 8787);
const origin = env.PUBLIC_ORIGIN ?? `http://localhost:${port}`;
if (env.NODE_ENV === 'production' && !origin.startsWith('https://')) throw new Error('In production PUBLIC_ORIGIN must be https.');
// SWITCH_URL: the terminal in the other mode (a paper server names the live one and back); the mode pill links there.
const switchUrl = env.SWITCH_URL || null;
if (switchUrl && !/^https?:\/\/[^/]/.test(switchUrl)) throw new Error('SWITCH_URL must be an http(s) URL.');
if (switchUrl && env.NODE_ENV === 'production' && !switchUrl.startsWith('https://')) throw new Error('In production SWITCH_URL must be https.');

/** FLUME_MASTER_KEY: 32 random bytes as base64 (openssl rand -base64 32); any other length is refused.
 *  Unset in paper mode: random per boot, so sessions and paper keys do not survive restarts. */
function masterKey(s: string | undefined) {
  if (!s) return randomBytes(32);
  const k = Buffer.from(s, 'base64');
  if (k.length !== 32) throw new Error('FLUME_MASTER_KEY must be 32 random bytes in base64 (openssl rand -base64 32).');
  return k;
}
/** SESSION_SECRET: at least 32 characters in live mode; hashed to the HMAC key. */
function sessionKey(s: string | undefined) {
  if (!s) return randomBytes(32);
  if (mode === 'live' && s.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');
  return createHash('sha256').update(s).digest();
}

export const config = {
  mode,
  port,
  host: env.HOST ?? '127.0.0.1',
  origin,
  switchUrl,
  secure: origin.startsWith('https://'),
  dataDir: env.DATA_DIR ?? 'data',
  markets: (env.MARKETS ?? 'SOL,BTC,ETH').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  pacificaNetwork: env.PACIFICA_NETWORK === 'testnet' ? ('testnet' as const) : ('mainnet' as const),
  pacificaFees: { takerBps: num('PACIFICA_TAKER_FEE_BPS', 4), makerBps: num('PACIFICA_MAKER_FEE_BPS', 1.5) },
  pacificaBuilderCode: env.PACIFICA_BUILDER_CODE || null,
  pacificaBuilderFeeBps: num('PACIFICA_BUILDER_FEE_BPS', 2),
  rpcUrl: env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
  priorityMicroLamports: num('SOLANA_PRIORITY_MICROLAMPORTS', 20_000),
  phoenixFeePayer: env.PHOENIX_FEE_PAYER_SECRET || null, // operator pays delegate fees when set
  paperBalanceUsd: num('PAPER_BALANCE_USD', 1000),
  caps: { orderUsd: num('CAP_ORDER_USD', 1000), positionUsd: num('CAP_POSITION_USD', 5000), dailyLossUsd: num('CAP_DAILY_LOSS_USD', 200) },
  masterKey: masterKey(env.FLUME_MASTER_KEY),
  sessionSecret: sessionKey(env.SESSION_SECRET),
  slippageBps: 50,
  // Operator alerts (a Kill, a close that will not go through, a silent venue): POSTed as { text, content } when set.
  alertWebhook: env.ALERT_WEBHOOK_URL || null,
  // A private server: only these wallets may sign in. Empty: anyone with a Solana wallet.
  allowedWallets: (env.ALLOWED_WALLETS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  // Nansen: smart money's open perp positions on Hyperliquid, one more input to the market read and the governor.
  nansenApiKey: env.NANSEN_API_KEY || null,
  // The agent's model: the market read before a session and the governor during it. No key: the rules answer.
  llm: {
    provider: env.LLM_PROVIDER === 'openai-compatible' ? ('openai-compatible' as const) : ('anthropic' as const),
    baseUrl: env.LLM_BASE_URL ?? '',
    apiKey: env.LLM_API_KEY || (env.LLM_PROVIDER === 'openai-compatible' ? '' : env.ANTHROPIC_API_KEY ?? ''),
    model: env.LLM_MODEL ?? '',
    thinkingOff: env.LLM_THINKING_OFF === 'yes', // openai-compatible only: the market read answers in seconds with reasoning off
    dailyCap: num('LLM_DAILY_CAP', 500),
  },
};
export type Config = typeof config;

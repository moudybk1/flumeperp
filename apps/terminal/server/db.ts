// SQLite through node:sqlite (07-Database). One file per mode: <DATA_DIR>/flume-<mode>.sqlite.
// The DDL below is the spec's, plus guest users (wallet = 'guest:<id>') for paper without a wallet.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(join(config.dataDir, `flume-${config.mode}.sqlite`));

db.exec(`
pragma journal_mode = wal;
pragma synchronous = normal;
pragma busy_timeout = 2000;
pragma foreign_keys = on;
create table if not exists users (id integer primary key, wallet text not null unique, created_at integer not null, signed_out_at integer);
create table if not exists venue_keys (user_id integer not null references users(id), venue text not null, account text not null, key_pub text not null, enc blob not null, iv blob not null, tag blob not null, status text not null, created_at integer not null, primary key (user_id, venue));
create table if not exists settings (user_id integer primary key references users(id), json text not null, updated_at integer not null);
create table if not exists orders (id text primary key, user_id integer not null, venue text not null, sym text not null, side text not null, size real not null, kind text not null, price real, reduce_only integer not null default 0, source text not null, plan_id integer, route_id integer, venue_ref text, status text not null, error text, created_at integer not null, updated_at integer not null);
create index if not exists orders_user on orders(user_id, created_at desc);
create index if not exists orders_ref on orders(venue_ref);
create table if not exists fills (id text primary key, user_id integer not null, venue text not null, sym text not null, side text not null, size real not null, price real not null, fee real not null, liquidity text, order_id text, external integer not null default 0, ts integer not null);
create index if not exists fills_user on fills(user_id, ts desc);
create table if not exists routes (id integer primary key, user_id integer, at integer not null, sym text not null, side text not null, size real not null, chosen text, pinned text, saved_bps real, quotes text not null);
create index if not exists routes_user on routes(user_id, id desc);
create table if not exists plans (id integer primary key, user_id integer not null, kind text not null, sym text not null, input text not null, state text not null, status text not null, outcome text, created_at integer not null, ended_at integer);
create index if not exists plans_user on plans(user_id, status);
create table if not exists venue_days (user_id integer not null, day text not null, venue text not null, start_equity real not null, equity real not null, primary key (user_id, day, venue));
drop table if exists day_marks;
create table if not exists paper_accounts (user_id integer not null, venue text not null, json text not null, updated_at integer not null, primary key (user_id, venue));
create table if not exists events (id integer primary key, user_id integer, kind text not null, detail text not null, at integer not null);
create index if not exists events_user on events(user_id, id desc);
`);
// venue_days.transfers: deposits minus withdrawals since started_at (the day's first equity), so moving money is not a result.
if (!(db.prepare('pragma table_info(venue_days)').all() as { name: string }[]).some((c) => c.name === 'transfers')) {
  db.exec('alter table venue_days add column transfers real not null default 0; alter table venue_days add column started_at integer;');
}
// venue_days.start_collateral, collateral: non-USD collateral (SOL on deposit) inside the equities, at market value. The
// day's result leaves out its price moves. A row from before these columns takes its start_collateral at its next tick.
if (!(db.prepare('pragma table_info(venue_days)').all() as { name: string }[]).some((c) => c.name === 'collateral')) {
  db.exec('alter table venue_days add column start_collateral real; alter table venue_days add column collateral real;');
}

type Row = Record<string, any>;
const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
const stmt = (sql: string) => {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
};
export const all = <T = Row>(sql: string, ...args: any[]) => stmt(sql).all(...args) as T[];
export const get = <T = Row>(sql: string, ...args: any[]) => stmt(sql).get(...args) as T | undefined;
export const run = (sql: string, ...args: any[]) => stmt(sql).run(...args);

export function event(userId: number | null, kind: string, detail: object = {}) {
  run('insert into events (user_id, kind, detail, at) values (?, ?, ?, ?)', userId, kind, JSON.stringify(detail), Date.now());
}

/** What the operator must hear with no tab open: journaled, logged, and posted to ALERT_WEBHOOK_URL when set. */
export function alert(userId: number | null, kind: string, text: string, detail: object = {}) {
  event(userId, kind, { ...detail, text });
  console.error(`ALERT user ${userId}: ${text}`);
  if (!config.alertWebhook) return;
  const body = JSON.stringify({ text: `Flume: ${text}`, content: `Flume: ${text}` }); // text: Slack and most webhooks; content: Discord
  void fetch(config.alertWebhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(8_000) }).catch((e) =>
    console.error(`alert webhook: ${(e as Error).message}`),
  );
}

export function userByWallet(wallet: string) {
  const now = Date.now();
  run('insert into users (wallet, created_at) values (?, ?) on conflict(wallet) do nothing', wallet, now);
  return get<{ id: number; wallet: string; signed_out_at: number | null }>('select id, wallet, signed_out_at from users where wallet = ?', wallet)!;
}

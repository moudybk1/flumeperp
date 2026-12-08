<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logos/flume-logo-horizontal-dark.svg">
    <img alt="Flume" src="docs/brand/logos/flume-logo-horizontal-light.svg" width="300">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/moudybk1/flumeperp/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/moudybk1/flumeperp/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 22.18 or later" src="https://img.shields.io/badge/node-%E2%89%A522.18-brightgreen.svg">
</p>

<p align="center">
  <a href="https://app.eflume.xyz"><b>Try it in paper mode</b></a> ·
  <a href="https://www.youtube.com/watch?v=tMF52GScyvk">Pitch video</a> ·
  <a href="https://mainnet.eflume.xyz">Mainnet terminal</a> ·
  <a href="https://eflume.xyz">Website</a>
</p>

Flume is a trading terminal for perpetual futures on Pacifica and Phoenix, the two order-book perp
venues on Solana. It quotes every market order on both books with the taker fee included and sends it
to whichever fills it cheaper, and it runs automated strategies from the same accounts while you trade
by hand.

It starts in paper mode, which reads both venues' live order books and simulates the fills, so you can
try all of it without a wallet, keys or funds. Live mode trades from your own venue accounts, and Flume
never takes custody of the money.

![The trade screen: SOL-PERP with both venues' books merged, three positions on two venues, and the ticket routing to Pacifica](docs/images/trade.png)

## Features

### Trading

- Market orders go to the venue with the better all-in price after fees, or to the venue you pick when
  you want one leg of a hedge.
- Limit orders rest on Pacifica as post-only.
- The order book shows both venues merged or one at a time. When the two books cross, it says where
  to buy and where to sell.
- Every routing decision is kept with both venues' all-in prices and the bps it saved, and the top bar
  adds the savings up in dollars.
- Leverage for manual orders is set from the order ticket, anywhere from 1x to 20x.
- On a phone, the trade screen splits into Chart, Book and Trade tabs, with Buy and Sell kept in reach.

![The Activity page: each routing decision with both venues' all-in prices and the bps saved; orders sent to a named venue are marked](docs/images/activity.png)

### Agentic strategies

The Agentic page runs strategies on the server, so they keep trading after you close the tab. Each
plan carries its own leverage, and the trade screen labels the positions a plan is managing.

**Agentic Trade** scalps a long or short bias on one market. The code checks the daily and four-hour
charts and only trades while both trend your way, entering when a 1, 5 or 15-minute close stretches two
average bar ranges past its 20-bar EMA. Each scalp gets a target and a stop three ranges out and is
closed after 48 bars if neither is hit. Before you start, an LLM sums up the D1, H4 and H1 charts.
Every 15 minutes after that it reviews the session and sets how much of your size the next scalps can
use, raising it by at most a quarter per review. The model can shrink the size or pause new entries but
never places an order, and when it doesn't answer in time the fixed rules decide instead.

**Delta-neutral** pairs go long on one venue and short the same size on the other, opened in matched
slices so price moves cancel out. With the long leg where funding is lower, which the setup recommends
from live rates, the pair collects the funding gap, and a single stop loss closes both legs.

**TWAP** splits a large order into even slices over minutes or hours and routes each slice to the
cheaper venue at the moment it goes out.

<p>
  <img alt="The Agentic page: the D1 and H4 trend gate, the AI read with Nansen smart money, funding gaps and TWAP costs" src="docs/images/agentic.png" width="49%">
  <img alt="The Market Read step of the Agentic Trade setup: trends, smart money, the AI read and nearby levels" src="docs/images/market-read.png" width="49%">
</p>

### Risk controls

Every opening order passes a check against your limits for order size, position size per market, daily
loss and slippage, and the operator's caps bound what those limits can be. The Kill button cancels
every order and closes every position on both venues, and it stops any plan that is running.

The Kill also fires on its own: at 100% of the daily loss limit, after a warning at 70%, and when a
venue where you hold a position stops sending prices for about 45 seconds. Until every position is
closed, it tries again every 15 seconds.

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React terminal] <-->|HTTP + event stream| S
  subgraph S[Flume server, Node.js]
    R[Router<br/>both books, fees in] --> G[Risk check]
    P[Plans<br/>agent, pair, TWAP] --> G
    G --> C[Venue clients<br/>paper or live]
    A[Agent model<br/>market read, governor] -.->|size only| P
    J[(SQLite journal<br/>orders, fills, routes, plans)]
  end
  C <--> PAC[Pacifica]
  C <--> PHX[Phoenix]
  A -.-> L[LLM<br/>DeepSeek, Claude or Kimi]
```

One Node.js process serves the API, the event stream that pushes live updates and the web app. Every
order is written to the SQLite journal before it goes to a venue, and running plans save their state on
each step, so a restart picks them up where they stopped.

## Getting started

You need Node.js 22.18 or later.

```bash
cd apps/terminal
npm install
cp .env.example .env
npm start
```

Then open http://localhost:8787. Every setting in `.env` is optional in paper mode, and the markets
default to SOL, BTC and ETH.

| Command | What it does |
| --- | --- |
| `npm start` | Builds the web app and starts the server |
| `npm run dev` | Rebuilds the web app and restarts the server on every change |
| `npm test` | Runs the engine tests |
| `npm run typecheck` | Type-checks the server and the web app |
| `npm run smoke` | Runs read-only checks against both venues before any order |
| `npm run replay` | Replays Agentic Trade's rules on past venue candles and reports each scalp after fees |
| `npm run strategies` | Replays candidate entry and exit rules for Agentic Trade the same way |

The marketing site in `apps/website` is a separate Next.js app with its own [README](apps/website/README.md).

### Connecting an AI model

Without an API key the agent runs on its fixed rules alone. To use a model, add its settings to
`apps/terminal/.env` and restart the server.

| Provider | Settings |
| --- | --- |
| DeepSeek | `LLM_PROVIDER=openai-compatible`, `LLM_BASE_URL=https://api.deepseek.com`, `LLM_MODEL=deepseek-flash`, `LLM_THINKING_OFF=yes`, `LLM_API_KEY` |
| Claude | `LLM_API_KEY`, with `claude-opus-5-5` as the model unless `LLM_MODEL` names another |
| Kimi or another OpenAI-compatible API | `LLM_PROVIDER=openai-compatible`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` |

`LLM_DAILY_CAP` limits how many answers the server asks the model for in a day, 500 by default.

### Smart money from Nansen

With `NANSEN_API_KEY` set, the market read and the governor also see smart money's open perp positions on
Hyperliquid: how much is long and short, and what it bought or sold over 24 hours. The read shows it under
the trend table, and the governor may trade smaller when it leans against your bias, never bigger. It comes
from one Nansen perp-screener call every 15 minutes for all markets (1 credit, so about 100 a day).

### Live trading

Live mode starts only when `FLUME_MODE=live` and `ALLOW_REAL_FUNDS=yes` are both set, together with a
`FLUME_MASTER_KEY` of 32 random bytes in base64 and a `SESSION_SECRET`. People sign in by signing a
message with their Solana wallet, which sends no transaction.

On Pacifica, Flume makes an agent key on the server, the user's wallet signs one message binding it to
their account, and Flume keeps it encrypted with AES-256-GCM under the master key; the user can revoke it on
Pacifica at any time, and pasting a key made on Pacifica still works. On Phoenix,
the user's wallet appoints Flume as a trading delegate while withdrawals stay with the wallet.
`.env.example` documents every setting.

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/terminal/server` | HTTP API, event stream, router, risk checks, plans, the agent and the venue clients |
| `apps/terminal/web` | The React app, bundled with esbuild |
| `apps/terminal/test` | Engine tests, run with Node's built-in test runner |
| `apps/terminal/scripts` | The smoke check and the replays behind Agentic Trade's rules |
| `apps/website` | The marketing site |
| `deploy` | systemd units, Caddy config and backups for one server, with a [guide](deploy/README.md) |
| `docs` | Screenshots, logos and social images |

## Disclaimer

Trading perpetual futures can lose you money. The agent's entries come from simple chart rules and the
model only adjusts their size, so nothing here promises a profit.

## License

MIT, see [LICENSE](LICENSE).

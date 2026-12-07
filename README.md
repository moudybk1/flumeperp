![Flume: every order, cheapest venue, after fees](flume-brand-identity/05-social-and-marketing/github-social-preview-1280x640.png)

# Flume

A perp trading terminal for Solana's two order-book venues, **Pacifica** and **Phoenix**. Every market
order is priced on both books, fees included, and sent to the cheaper one. Beside manual trading, the
**Agentic** page runs strategies that trade on their own from your own accounts: an AI-governed
scalping agent, delta-neutral funding pairs and TWAP.

Paper mode is the default: real order books from both venues, simulated fills, no keys. Live mode
trades real funds on your own venue accounts.

## What it does

**Trade**

- Smart routing: each market order is quoted on both venues after the taker fee and within the
  slippage limit, and goes where it fills cheapest. Or pin it to one venue.
- Post-only limit orders on Pacifica.
- Both books side by side, candles, trades, positions, open orders, fills and every routing decision.
- Leverage for manual orders, 1 to 20x, set from the ticket.

**Agentic**: strategies that run on the server, with the browser tab closed too

- **Agentic Trade.** Your long or short bias, scalped. Code reads D1 and H4 (the close against a
  sloping 20-bar EMA) and trades only while both point your way. It enters when a 1m, 5m or 15m close
  sits two bar ranges past its 20-bar average, with a target and a stop three ranges out and a 48-bar
  time stop. An LLM sums up D1, H4 and H1 before you start and, every 15 minutes, sets how much of
  your size the next scalps may use: 0 to 1x, raised at most 0.25 per review. It never places an
  order; when it is off, late or wrong, fixed rules answer instead.
- **Delta-neutral.** Long on the venue where funding is lower, short where it is higher, opened in
  matched slices. One stop loss closes both legs.
- **TWAP.** A large order in even slices over minutes or hours, each slice routed to the cheaper venue.
- Every plan has its own leverage, and the Trade tab marks the positions each plan manages.

**Risk**

- Max order, max position, daily loss limit and slippage, clamped to the operator's caps.
- Kill: cancels every order, closes every position on both venues and stops every plan, in one click.

## How it fits together

```mermaid
flowchart LR
  B[Browser<br/>React terminal] <-->|HTTP + event stream| S
  subgraph S[Flume server, Node 22]
    R[Router<br/>both books, fees in] --> G[Risk gate]
    P[Plans<br/>agent, pair, TWAP] --> G
    G --> C[Venue clients<br/>paper or live]
    A[Agent model<br/>market read, governor] -.->|size only| P
    J[(SQLite journal<br/>orders, fills, routes, plans)]
  end
  C <--> PAC[Pacifica]
  C <--> PHX[Phoenix]
  A -.-> L[LLM<br/>DeepSeek, Claude or Kimi]
```

## Run it

Needs Node 22.18 or later.

```bash
cd apps/terminal
npm install
cp .env.example .env   # every value is optional in paper mode
npm start              # builds the web app, then serves http://localhost:8787
```

`npm run dev` rebuilds the web app and restarts the server on every change. `npm test` runs the engine
tests, `npm run typecheck` checks the types, and `npm run smoke` runs read-only checks against both
venues before any order. Markets default to SOL, BTC and ETH (`MARKETS`).

The marketing site: `cd apps/website && npm install && npm run dev`.

### The agent's model

Without a key the agent still trades, and fixed rules answer in the model's place. To turn the model
on, set these in `apps/terminal/.env`:

| Provider | Settings |
| --- | --- |
| DeepSeek | `LLM_PROVIDER=openai-compatible`, `LLM_BASE_URL=https://api.deepseek.com`, `LLM_MODEL=deepseek-flash`, `LLM_THINKING_OFF=yes`, `LLM_API_KEY` |
| Claude | `LLM_API_KEY` (model `claude-opus-5-5` unless `LLM_MODEL` says otherwise) |
| Kimi, or any OpenAI-compatible API | `LLM_PROVIDER=openai-compatible`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` |

`LLM_DAILY_CAP` (default 500) caps the model's answers per day.

### Live mode

Live trading needs `FLUME_MODE=live` and `ALLOW_REAL_FUNDS=yes` together, plus `FLUME_MASTER_KEY`
(32 random bytes in base64) and `SESSION_SECRET`. Users sign in with their Solana wallet: a signed
message, no transaction. On Pacifica, Flume trades with an agent key the user creates there, stored
encrypted (AES-256-GCM) under the master key; it can be deleted on Pacifica at any time. On Phoenix,
the user's wallet names a trading delegate, and withdrawals stay with the wallet. `.env.example`
documents every setting.

## Repository

| Path | What |
| --- | --- |
| `apps/terminal` | The terminal. `server/`: HTTP API, event stream, router, risk, plans, agent and venue clients. `web/`: the React app, bundled with esbuild. |
| `apps/website` | The marketing site (Next.js). |
| `Flume-Docs` | Blueprint, MVP, PRD, security, API, user flow, database, go-to-market and infrastructure docs. |
| `flume-brand-identity` | Brand book, logos, favicons, design tokens and social assets. |

## Disclaimer

Trading perpetual futures carries risk of loss. The agent's triggers are plain chart rules and the
model only sizes them; neither promises a profit. Flume never holds your funds.

## License

[MIT](LICENSE)

# Flume — UI Microcopy Dictionary

Standardized copy for critical flows in the Flume web application, ensuring tone consistency and clear recovery guidance ("what happened + what to do next").

## 1. Sign-In & Onboarding
- **Dialog Title:** `Sign in with a Solana wallet`
- **Dialog Subtitle:** `Your wallet signs a message: no transaction, no fee, no funds moved.`
- **No Wallet State:** `No Solana wallet in this browser. Install Phantom, Solflare or Backpack, then reload.`
- **Wrong Wallet After Reload:** `Connect the wallet you signed in with.`
- **Paper Mode Notice:** `This server runs in paper mode: real books from both venues, simulated fills, a $1,000 paper balance on each venue. No keys needed: open Trade or Delta-neutral and start.`

## 2. Venue Connections
- **Pacifica Key Warning:** `Never paste your wallet's own key: Flume refuses it.`
- **Pacifica Connected Toast:** `Pacifica connected.`
- **Phoenix No Account:** `No Phoenix account for this wallet yet. Open and fund it on phoenix.trade first.`
- **Phoenix Delegated Toast:** `Phoenix delegation active (<delegate short address>).`
- **Phoenix Low SOL Warning:** `The delegate is low on SOL: send it 0.01 SOL so orders can land.`

## 3. Order Ticket & Routing Hints
- **Auto Route Hint:** `Routed to the cheapest venue, fees included.`
- **Named Venue Hint:** `Sent to this venue only: one leg of a hedge.`
- **Limit Order Hint:** `Limit orders rest on Pacifica.`
- **Post-Order Proof Line:** `Last order: <venue> <n> bps cheaper than the other venue`
- **Empty Markets Data:** `Waiting for the venues' market data...`
- **Empty Positions / Orders / Fills:** `No open positions.` / `No open orders.` / `No fills yet.`

## 4. Risk Gate & Stale-Data Refusals
- **Zero Size:** `Size must be above zero.`
- **Stale Book (Opening):** `This venue's prices are stale; Flume does not trade on old data.`
- **Stale Book (Phoenix Close):** `Phoenix prices are stale, so Flume cannot price this close. Close it on Phoenix's app, or retry when data returns.`
- **Kill Active:** `Trading is stopped (Kill). Resume it on the Risk page first.`
- **Per-Order Limit:** `This order is <amount> USD; your limit per order is <limit> USD.`
- **Venue Minimum:** `This order is <amount> USD; the minimum on <venue> is <min> USD.`
- **Per-Market Limit:** `This would take your <market> position to <amount> USD; your limit is <limit> USD.`
- **Margin Check:** `Needs about <need> USD of margin at <lev>x; <free> USD is free on that venue.`
- **Slippage Cap:** `Slippage above 3% is refused.`
- **Price Band:** `The limit price is more than 5% from the market. Check it.`
- **Daily Loss Warning (70%):** `Today's loss is <loss> USD, 70% of your <limit> USD limit.`

## 5. Kill Switch & Recovery
- **Confirmation Prompt:** `Kill: cancel every order and close every position on every venue?`
- **Full Success Toast:** `Kill done: orders cancelled, positions closed. Trading is stopped until you resume it.`
- **Ordered Close / Held Hedge Toast:** `Kill: <venue> could not be closed (<error>). Your <market> position on <other venue> was kept so the hedge stays. Close both on the venues' apps, or press Close all when data returns.`
- **Global Stopped Banner:** `Trading is stopped (Kill: <reason>). Resume it on the Risk page.`

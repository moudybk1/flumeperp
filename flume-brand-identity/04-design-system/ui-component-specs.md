# Flume — UI Component & Screen Specification

This specification translates the Flume Brand Identity into concrete visual and interaction rules for every screen in the Flume web application (`web/src/*`).

---

## 1. Global Application Shell

### 1.1 Header Bar (`height: 56px`, surface `#11161F`, bottom border `1px solid #1D2533`)
- **Left:** Horizontal `FlumeLogo` (`height: 24px`, links to `/` Markets).
- **Center Navigation:** Single-row links (`13px`, `Inter 500`): `Markets`, `Trade`, `Delta-neutral`, `TWAP`, `Venues`, `Risk`, `Activity`. Active route uses `#F4F6F9` text with a crisp `2px` `#00D4FF` bottom indicator bar. On viewports below `768px` (down to `360px`), navigation wraps cleanly onto a secondary scrollable row.
- **Right Cluster:**
  1. **Mode Badge:** `PAPER` (`--flume-warn` amber pill) or `LIVE` (`--flume-ok` green pill with live dot). Never use ambiguous icons alone.
  2. **Signed-In State:** Total equity in `JetBrains Mono` (`tabular-nums`), persistent **`Kill`** button (`.flume-btn--kill`, red outline on `#0A0D12` turning solid `#EF4444` on hover), and `<short address> · Sign out`.
  3. **Signed-Out State:** Primary `Sign in` button (`.flume-btn--primary`, `#00D4FF` background with `#0A0D12` text).

### 1.2 Stopped Trading Banner (Active Kill State)
- Persistent full-width bar directly beneath the header whenever `account.killed !== null`.
- Surface: `rgba(239, 68, 68, 0.14)` with `1px solid #EF4444` bottom border and `#FECACA` text.
- Exact copy: `Trading is stopped (Kill: <reason>). Resume it on the Risk page.` with an inline underlined link to `/risk`.

### 1.3 Toasts & Error Boundaries
- **Toasts:** Anchored bottom-right (`16px` inset), one toast at a time, crisp `3px` left accent border (`#16C784` ok, `#F59E0B` warn, `#EF4444` bad) on `#161D29` elevated surface.
- **Page Error Boundary:** Renders cleanly inside the page area while keeping Header and `Kill` fully interactive: `"This page hit an error: <message>. Reload the page; your orders and positions are unaffected."`

### 1.4 Global Footer
- Muted (`#7B879B`, `12px`), top border `1px solid #1D2533`, mandatory compliance statement:
  > `"Flume routes your orders to your own accounts on Pacifica and Phoenix. It never holds your funds or your wallet's key. Trading perps carries risk of loss."`

---

## 2. Screen-by-Screen Design Rules

### 2.1 Markets (`/`, Public)
- **Hero Block:** Compact, high-signal, zero marketing fluff. Headline in `Space Grotesk 700` (`36px`): `"One terminal for Solana perps."` Subcopy explaining routing, slicing, pairs, one loss limit, and one Kill. Two actions: `Get started` (or `Open the terminal` when signed in) in `#00D4FF`, and secondary `See funding spreads`.
- **Live Markets Table:** Columns: `Market | Venue | Bid | Ask | Spread | Taker fee | Funding / h | Data`.
  - Best bid and best ask across venues highlighted in `#16C784` with bold tabular numerals.
  - Funding rates: positive (longs pay) in `#EF4444`, negative (longs receive) in `#16C784`, always prefixed with explicit `+` or `-` sign.
  - Data badge: `LIVE` (`#16C784`) when book age < 10s, `STALE` (`#F59E0B`) otherwise.
- **"Where would this order go?" Route Preview Card:** Interactive selector (`Market`, `Buy / Sell`, `Size USD` default `5,000`), refreshing every 2 seconds. Winning venue row gets a crisp `1px solid #00D4FF` left highlight and `BEST` cyan pill badge. Explicit sentence below stating chosen venue and exact `saved bps`.
- **Funding Spread Table:** Columns: `Market | Long on | Short on | Earns / h | APR`, followed by required disclaimer note: `"Before fees and price moves. Funding rates change every hour; a pair earns this only while the gap lasts."`

### 2.2 Trade (`/trade`, Signed-In)
- **Top Strip:** Segmented market selector (`SOL`, `BTC`, `ETH`) with active pill in `#00D4FF` soft fill + venue balance readout (`Pacifica: $... · Phoenix: $...` or connection status badge).
- **Three-Column Desktop Grid (stacks cleanly on mobile):**
  1. **Order Ticket:** Explicit `Buy / Long` (`#16C784`) and `Sell / Short` (`#EF4444`) segmented tabs, `Market` vs `Limit (post-only)` toggle, `Venue` selector (`Best price (routed)`, `Pacifica only`, `Phoenix only`), `Size (USD)` with live base-unit conversion (`≈ <size> <market>`), `Limit price` (when limit selected), `Reduce only` checkbox, and full-width submit CTA (`Buy SOL` / `Sell SOL`). Inline field validation errors render directly beneath the offending input in `#FCA5A5`.
  2. **Dual Live Order Books:** Side-by-side panels for Pacifica and Phoenix, 8 levels per side, asks above (`#EF4444` price), centered mid price (`#F4F6F9` bold mono), bids below (`#16C784` price). Header displays `LIVE/STALE` badge + `fee X bps`.
  3. **Bottom Workspace Tabs / Panels:**
     - **Positions:** Net market row (`Close all`) + expandable/indented venue leg rows (`Close`). Any leg preserved during a stale-data Kill carries a prominent amber `HELD` badge.
     - **Open Orders:** Resting limit orders per venue with filled progress and single-click `Cancel`. External orders display an `OUTSIDE FLUME` neutral badge.
     - **Recent Fills:** Last 12 fills in compact monospace rows (`OUTSIDE FLUME` badge where `external === 1`).

### 2.3 Delta-Neutral (`/pairs`, Signed-In)
- **Pair Builder Form:** Market selector, per-leg USD notional (default `100`), direction selector with cyan funding suggestion hint (`"Suggested from funding: long on <venue>, short on <venue>."`), live stat strip (hourly funding per leg, estimated USD/hr yield, APR), slices (default `4`), interval seconds (default `10`), mandatory stop loss USD (default `10`), optional take profit USD (default `0`).
- **Direction Warning:** Amber banner if chosen direction pays funding (`"At current rates this direction pays funding. Flip it, or wait for the gap to change."`).
- **Pair Cards (`Your pairs`):** Status badge (`opening`, `open`, `closing`, or final outcome including `hedge_held` in amber), matched long/short leg breakdown, net exposure `%` highlighted amber above `5%`, live PnL, hourly funding estimate, stop trigger, last two errors, and `Close both legs` button.

### 2.4 TWAP (`/twap`, Signed-In)
- **Form:** Side (`Buy` / `Sell`), Market, Total USD (`500`), Slices (`5`), Duration minutes (`10`), Venue (`Best price per slice`, `Pacifica only`, `Phoenix only`), `Start TWAP` button.
- **Plan Cards (`Your TWAPs`):** Progress bar (`#00D4FF` fill on `#1D2533` track), slices completed (`2 / 5`), filled USD, volume-weighted average price, status badge, last two errors, and `Cancel` button.

### 2.5 Venues (`/venues`, Signed-In)
- **Paper Mode Notice:** Clean informational card replacing live key forms when `mode === 'paper'`.
- **Two Equal Venue Cards (`Pacifica` & `Phoenix`):**
  - Clear numbered 3-step onboarding checklist.
  - Status badge (`connected`, `not_connected`, `error`, `revoked`), equity, free margin.
  - Pacifica: password-masked agent key input with explicit warning (`"Never paste your wallet's own key: Flume refuses it."`), `Validate and save`, `Remove key`. Builder approval section rendered only when `builder.pacifica` is configured (hidden during hackathon).
  - Phoenix: `Delegate trading` button (disabled with guidance if wallet lacks a Phoenix account), delegate short address, SOL fee balance with amber low-SOL warning below `0.002 SOL`, and `Revoke on Phoenix`.

### 2.6 Risk (`/risk`, Signed-In)
- **Stopped Notice Card:** Displayed at top when Kill is active, showing timestamp, reason, `"Closing orders still go out."`, and primary `Resume trading` action.
- **Today (UTC) Loss Gauge:** Start-of-day equity, current equity, daily loss USD (turns `#EF4444` at `>=70%` of limit), limit USD, horizontal progress bar, and mandatory transfer disclosure: `"Deposits and withdrawals on a venue move this figure: a withdrawal counts as loss."`
- **Your Limits Form:** Five numeric inputs (`Max per order`, `Max position per market`, `Daily loss limit`, `Leverage`, `Market order slippage (bps)`) displaying server operator caps beside the section header, with `Save limits`.

### 2.7 Activity (`/activity`, Signed-In)
- Four crisp tabs (`Orders`, `Fills`, `Routing decisions`, `Events`) displaying up to 100 newest rows in horizontally scrollable monospace tables.
- `Routing decisions` tab is Flume's primary trust proof: displays timestamp, order summary, chosen venue (or `NAMED` badge), all-in effective price per venue (`partial` badge if unable to fill), and `saved bps` highlighted in `#00D4FF`.

### 2.8 Sign-In Dialog (Modal Overlay)
- Backdrop: `rgba(10, 13, 18, 0.80)` with subtle blur; modal surface `#11161F`, border `#2A3649`.
- Title: `"Sign in with a Solana wallet"`.
- Reassurance copy: `"Your wallet signs a message: no transaction, no fee, no funds moved."`
- Wallet Standard list with icon + name; empty state naming Phantom, Solflare, and Backpack.

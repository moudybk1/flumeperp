# Flume — Complete Brand Identity Guidelines (Version 1.1)

**Product:** Flume — Multi-Venue Trading Terminal for Solana Perpetual Futures  
**Venues:** Pacifica & Phoenix  
**Visual Direction:** Swiss-Minimalist Institutional Fintech — Modern, Fast, Simple  
**Locked Logo System:** Dual-Stream Conduit Icon + Aerospace Extended `FLUME` Wordmark  
**Core 3-Color System:** Obsidian Black (`#0A0D12`) • Titanium White (`#F4F6F9`) • Electric Cyan (`#00D4FF`)

---

## 1. Brand Foundation & Strategic Positioning

Flume unifies fragmented Solana perpetual futures liquidity into a single, disciplined execution terminal. Traders connect Pacifica and Phoenix once using revocable, trading-only credentials and operate both books from one order ticket—complete with verifiable smart order routing, TWAP execution, hedged delta-neutral funding pairs, one cross-venue risk gate, and a single Kill switch.

### Core Brand Pillars
1. **Your keys, your funds.** Non-custodial by architecture; Flume never receives or stores a user's wallet private key.
2. **Every order to the cheapest venue, with proof.** Full-depth order-book sweeps plus taker/builder fees, with every decision stored alongside both venues' all-in quotes.
3. **Two venues, one position.** Net and per-venue visibility treated as one unified book.
4. **Hard limits first.** Every opening order clears the risk gate; closing orders are never blocked by limits, and stale-data Kills protect hedges via ordered closes.
5. **Try before funding.** Paper mode runs the exact same engine on real live order books with simulated fills.

---

## 2. Logo System & Geometric Construction

### 2.1 Anatomy of the Mark
- **Dual-Stream Conduit Icon:** Two mathematically concentric quarter-circle arcs rising cleanly from a flat horizontal baseline and sweeping forward into parallel right-pointing channels sliced by one unified diagonal bevel (`slope dx/dy = -0.64`).
  - **Outer Stream (`#F4F6F9`):** Primary liquidity flow and structural precision.
  - **Inner Stream (`#00D4FF`):** High-velocity Solana execution and the parallel second venue flowing in sync.
  - **Negative-Space Channel (2:1 stroke-to-gap ratio):** Symbolizes clean separation of venue custody combined into one frictionless conduit (*flume*).
- **Aerospace Extended Wordmark (`FLUME`):** Custom-engineered geometric uppercase typography with wide architectural stance, squircle-rounded outer corners, flat-cut terminals, and signature parallel diagonal bevel cuts on the right arms of `F` echoing the icon's slash angle.

### 2.2 Official Lockups & When to Use Them
| Lockup | File Reference | Approved Contexts |
| :--- | :--- | :--- |
| **Primary Stacked** | `flume-logo-stacked-dark.svg` | Hero splashes, pitch deck covers, video thumbnails, square social cards |
| **Horizontal Navbar** | `flume-logo-horizontal-dark.svg` | Global terminal header (`height: 24px`), documentation headers, horizontal banners |
| **Light-Mode Lockups** | `flume-logo-*-light.svg` | White paper prints, light-background partner slides, documentation PDFs |
| **Icon-Only Mark** | `flume-icon-dark.svg` / `favicon.svg` | Browser favicons (`16px–64px`), X/GitHub/Discord avatars, app icon badges |
| **Monochrome Marks** | `flume-logo-mono-*.svg` | Single-color print, engraved merchandise, partner logo walls |

### 2.3 Clear Space, Minimum Sizes & Don'ts
- **Minimum Clear Space:** Maintain padding equal to `0.5x` the cap height of `F` on all four sides.
- **Minimum Width:** Horizontal lockup `>= 96px` digital (`25mm` print); Stacked lockup `>= 64px`; Icon-only mark `>= 16px` (`favicon.svg`).
- **Strictly Prohibited:**
  - Do NOT add neon glows, drop shadows, 3D bevels, or color gradients to the flat vector mark.
  - Do NOT stretch, skew, rotate, or alter the 2:1 stroke-to-gap ratio between the two streams.
  - Do NOT swap the wordmark font to a generic system font in official brand assets.
  - Do NOT place the white dark-mode lockup on light or low-contrast backgrounds.

---

## 3. Three-Color Brand System & Semantic Extensions

Flume is intentionally anchored on **three disciplined brand colors** so the identity remains instantly recognizable, fast to scan, and visually distinct from trading P&L colors:

1. **Obsidian Black (`#0A0D12`)** — RGB `(10, 13, 18)` — CMYK `(44, 28, 0, 93)` — Primary terminal canvas & dark background.
2. **Titanium White (`#F4F6F9`)** — RGB `(244, 246, 249)` — CMYK `(2, 1, 0, 2)` — Primary foreground, outer stream, wordmark, and crisp data legibility.
3. **Electric Cyan (`#00D4FF`)** — RGB `(0, 212, 255)` — CMYK `(100, 17, 0, 0)` — Signature speed accent, inner stream, active navigation, and smart-routing proof highlights.

### Extended Terminal UI Neutrals & Semantics
- **Surfaces:** Card `#11161F`, Elevated `#161D29`, Hover `#1B2433`, Hairline Border `#1D2533`, Strong Border `#2A3649`.
- **Secondary Copy:** Secondary `#A9B4C6`, Muted `#7B879B`.
- **Trading Semantics (Strictly Functional, Never Brand Decoration):**
  - Signal Green `#16C784` (Best Bid/Ask, `LIVE`, `CONNECTED`, `BUY`, Negative Funding)
  - Caution Amber `#F59E0B` (`PAPER`, `STALE`, `HELD`, Net Exposure `>5%`, Low Delegate SOL)
  - Alert Red `#EF4444` (`KILL`, Stopped Banner, Daily Loss `>=70%`, `SELL`, Positive Funding)

---

## 4. Typography System

- **Logo Wordmark:** Custom vector Aerospace Extended `FLUME` (always rendered as SVG, never live HTML text).
- **Display & Page Headlines:** `Space Grotesk` (SemiBold 600 / Bold 700, tracking `-0.02em`).
- **Interface & Controls:** `Inter` (Regular 400 / Medium 500 / SemiBold 600, base `14px`).
- **Financial & Order Book Data:** `JetBrains Mono` with mandatory `font-variant-numeric: tabular-nums` so real-time 1-second Server-Sent Events (SSE) market updates never jitter horizontally.

---

## 5. Digital & Marketing Application
Complete production assets are included in this package:
- **Web App Drop-Ins:** `favicon.svg`, `favicon.ico`, PNG icons, `site.webmanifest`, `flume-tokens.css`, `FlumeLogo.tsx`.
- **Social & Hackathon Kit:** X/Twitter Header (`1500x500`), X Avatar (`800x800`), GitHub Social Preview (`1280x640`), OpenGraph Card (`1200x630`), Hackathon Demo Thumbnail (`1920x1080`), Pitch Deck Cover (`1920x1080`).
- **Copy & Compliance:** Brand Voice Playbook, Security Wording Compliance Matrix, and UI Microcopy Dictionary.

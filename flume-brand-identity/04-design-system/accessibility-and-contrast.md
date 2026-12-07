# Flume — Accessibility & Contrast Compliance Audit

Flume adheres to **WCAG 2.1 Level AA** (targeting AAA for primary trading numerals) and fulfills **NFR-9** and **NFR-10** across desktop browsers and mobile viewports down to `360px`.

## 1. Color Contrast Matrix

| Foreground Token | Hex | Background Token | Hex | Contrast Ratio | WCAG Rating | Approved Usage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Titanium White | `#F4F6F9` | Obsidian Black | `#0A0D12` | **18.0 : 1** | AAA | Primary copy, prices, wordmark |
| Titanium White | `#F4F6F9` | Slate Surface | `#11161F` | **16.2 : 1** | AAA | Card headings, table values |
| Secondary Text | `#A9B4C6` | Obsidian Black | `#0A0D12` | **9.3 : 1** | AAA | Subheadings, metadata, hints |
| Secondary Text | `#A9B4C6` | Slate Surface | `#11161F` | **8.4 : 1** | AAA | Table headers, secondary labels |
| Muted Text | `#7B879B` | Obsidian Black | `#0A0D12` | **5.4 : 1** | AA | Footnotes, timestamps, placeholders |
| Muted Text | `#7B879B` | Slate Surface | `#11161F` | **4.9 : 1** | AA | Inactive tab text, helper notes |
| Electric Cyan | `#00D4FF` | Obsidian Black | `#0A0D12` | **11.4 : 1** | AAA | Brand accent text, links, `BEST` badge |
| Electric Cyan | `#00D4FF` | Slate Surface | `#11161F` | **10.3 : 1** | AAA | Active highlights, routing savings |
| Obsidian Black | `#0A0D12` | Electric Cyan | `#00D4FF` | **11.4 : 1** | AAA | Primary button label on Cyan CTA |
| Signal Green | `#16C784` | Obsidian Black | `#0A0D12` | **9.1 : 1** | AAA | Best bid/ask, `LIVE`, negative funding |
| Caution Amber | `#F59E0B` | Obsidian Black | `#0A0D12` | **9.4 : 1** | AAA | `STALE`, `HELD`, `PAPER`, exposure warning |
| Alert Red | `#EF4444` | Obsidian Black | `#0A0D12` | **5.1 : 1** | AA | Positive funding, danger icons, borders |
| Light Danger Text | `#FCA5A5` | Danger Soft Surface | `#2B141A` | **8.1 : 1** | AAA | Kill button text, stopped banner, inline errors |

## 2. Non-Color-Only Encoding Rules (NFR-9)
1. **Buy / Sell & Long / Short:** Never rely on green vs. red alone. Every side indicator must display explicit text (`Buy / Long`, `Sell / Short`, `BUY`, `SELL`).
2. **Funding Direction:** Always render explicit `+` or `-` signs alongside color coding (`+0.0042%/h` in red, `-0.0018%/h` in green).
3. **Feed & Venue Status:** Always pair colored dots with text pills (`LIVE`, `STALE`, `CONNECTED`, `NOT CONNECTED`, `REVOKED`, `ERROR`, `HELD`).
4. **Keyboard Navigation & Focus:** Every button, segmented control, table action, modal wallet item, and input must support Tab navigation and display the crisp dual-ring focus outline (`0 0 0 2px #0A0D12, 0 0 0 4px #00D4FF`).
5. **Responsive Legibility (NFR-10):** Minimum UI text size `12px` (`11px` allowed only for uppercase monospace badges). Data tables scroll horizontally inside `.flume-table-wrap` without clipping columns down to `360px` width.

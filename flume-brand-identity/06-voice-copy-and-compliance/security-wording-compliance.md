# Flume — Security, Custody & Marketing Wording Compliance

Every UI string, README paragraph, X thread, pitch deck slide, and video narration for Flume MUST follow these mandatory accuracy rules derived from Flume's Security and GTM specifications.

## 1. Approved vs. Prohibited Statements

| Topic | APPROVED Wording (Use Exactly or Faithfully) | PROHIBITED Wording (Never Use) |
| :--- | :--- | :--- |
| **Overall Custody** | `"Flume never holds your funds or your wallet's key."` | `"Zero risk"`, `"100% hack-proof"`, `"completely trustless"` (the operator runs the server holding sealed trading keys, which is disclosed honestly). |
| **Pacifica Agent Key** | `"Flume trades with an agent key you create on Pacifica. You can delete it on Pacifica at any time."` | **NEVER** say `"Pacifica agent keys cannot withdraw."` (Pacifica's public documentation does not explicitly scope out withdrawals for agent keys.) |
| **Phoenix Delegate** | `"Your wallet names a key Flume holds as your account's trading delegate. Phoenix keeps withdrawals with your wallet. Revoke it any time, here or on Phoenix."` | `"Flume controls your Phoenix wallet"` or claiming delegated limit orders/cancels are guaranteed before live verification. |
| **Delta-Neutral Pairs** | Always pair with: `"Before fees and price moves. Funding rates change every hour; a pair earns this only while the gap lasts."` | `"Risk-free yield"`, `"guaranteed APR"`, `"free money arbitrage"`. |
| **Trading Risk** | Always include: `"Trading perps carries risk of loss."` | Any promise or guarantee of returns. |
| **Daily Loss Limit** | Disclose plainly on the Risk page: `"Deposits and withdrawals on a venue move this figure: a withdrawal counts as loss."` | Implying transfer-aware PnL tracking exists in Version 1. |
| **Builder Fees** | Disclose exact bps on the Venues page before approval. During hackathon submission: `"Builder fees are switched off (0 bps) for the hackathon build."` | Claiming fees are hidden or claiming builder fees are active when unconfigured. |
| **Product Naming** | Use **Flume** exclusively across code, UI, docs, and socials. | Any legacy, draft, or external project names. |

## 2. Pre-Publication Copy Checklist
Before publishing any landing page, thread, video script, or UI release, verify:
- [ ] Product is referred to solely as **Flume**.
- [ ] No statement claims Pacifica agent keys "cannot withdraw."
- [ ] Phoenix withdrawal protection accurately attributes collateral control to the user's authority wallet.
- [ ] Every mention of delta-neutral funding yield states that funding rates change and fees/price moves apply.
- [ ] Every public surface includes `"Trading perps carries risk of loss."`
- [ ] All routing metrics or saved-bps numbers clearly distinguish live measured data from illustrative examples.

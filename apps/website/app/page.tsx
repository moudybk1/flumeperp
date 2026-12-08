import type { ReactNode } from 'react';
import { FlumeLogo } from '@/components/FlumeLogo';
import Motion from '@/components/Motion';
import { LINKS } from '@/lib/site';

const Arrow = () => (
  <span className="arrow" aria-hidden="true">
    →
  </span>
);

/** Tag chip + two-line headline. */
function Head({ chip, a, b, as: Tag = 'h2' }: { chip: string; a: string; b: string; as?: 'h1' | 'h2' }) {
  return (
    <div className="head">
      <span className="chip">
        <span data-scramble>{chip}</span>
      </span>
      <Tag className="title">
        <span className="line">
          <span>{a}</span>
        </span>{' '}
        <span className="line">
          <span>{b}</span>
        </span>
      </Tag>
    </div>
  );
}

// Points of the 3D figure, as world x,y,z (VENUES and GATE in components/Scene.tsx)
const A = '-5.54,0.7,-7.09'; // book A
const B = '5.31,0.7,-7.88'; // book B, the cheaper one in the figures
const ME = '0,0.15,0'; // the trader's side: the plate at the foot of the column
const GATE = '0,0.05,3.2'; // where the gate gauge starts and ends
const WARN = '-3.04,0.05,-0.99'; // 70% of the way round the gate

type Tag = [at: string, name: string, text: string, mod?: string];

/**
 * The caption of one figure of the 3D scene. `set` is the scene state it explains (lib/stage.ts),
 * `tags` are the labels pinned to the figure, `anchor` is the point its leader ends on.
 */
function Callout({
  anchor,
  title,
  set,
  tags,
  children,
}: {
  anchor: string;
  title: string;
  set?: string;
  tags: Tag[];
  children: ReactNode;
}) {
  return (
    <>
      <article className="callout" data-callout data-anchor={anchor} data-set={set}>
        <h3>
          <span data-scramble>{title}</span>
        </h3>
        {children}
      </article>
      {tags.map(([at, name, text, mod = '']) => (
        <span className={`tag ${mod}`} data-tag data-anchor={at} key={at} aria-hidden="true">
          <span className="tag-label">
            <b data-scramble>{name}</b>
            <span data-scramble>{text}</span>
          </span>
        </span>
      ))}
    </>
  );
}

const STEPS = [
  {
    tag: 'Sign in',
    title: 'Sign with your wallet',
    text: 'Any Wallet Standard wallet works. Your wallet signs a message: no transaction, no fee, no funds moved.',
  },
  {
    tag: 'Connect',
    title: 'Link both venues',
    text: 'On Pacifica, Flume makes a trading key and your wallet signs one message binding it to your account; it can trade but not withdraw, and you can revoke it on Pacifica at any time. On Phoenix, your wallet names a trading delegate, and Phoenix keeps withdrawals with your wallet.',
  },
  {
    tag: 'Route',
    title: 'Send one order',
    text: 'Flume prices a market order on both books, fees included, and routes it to the cheaper venue, or to the one you name. The Activity page keeps both quotes and the bps saved.',
  },
  {
    tag: 'Control',
    title: 'Keep the Kill close',
    text: 'Every opening order clears one risk gate; closing orders are never blocked. One Kill cancels every order and closes every position on both venues.',
  },
];

// Why each kind of trader would use Flume: the chore it takes away, never a promised gain. The notes stay factual:
// TWAP limits in server/main.ts, default risk limits in server/engine/risk.ts
const TRADERS = [
  {
    who: 'Pacifica traders',
    text: 'Know before you send whether Phoenix would fill the same order for less, without opening a second app.',
    note: "Both prices include each venue's taker fee.",
  },
  {
    who: 'Phoenix traders',
    text: "When Pacifica's book has the better price for your size, your order goes there from the same ticket.",
    note: 'Every routed order keeps both quotes, so you can check the choice later.',
  },
  {
    who: 'Funding traders',
    text: 'Open the long on one venue and the short on the other as one trade, not two apps and two orders that fill apart.',
    note: 'Funding rates change and can turn against a pair. Fees and price moves count as well.',
  },
  {
    who: 'Size traders',
    text: 'Spread a large order over time instead of hitting one book at once.',
    note: 'Up to 200 slices over as long as 24 hours. With the venue on auto, each slice goes to the better price.',
  },
  {
    who: 'Newcomers',
    text: 'Learn perps on live markets without risking money: real order books, simulated fills.',
    note: "Default limits cap an order at $250 and a day's loss at $50.",
  },
];

// Terminal fragment rows. Prices are illustrative; taker fees are the venues' published rates.
const MARKETS = [
  ['SOL', 'Pacifica', '142.31', '142.36', '4.0 bps', '+0.0012%', false, false],
  ['SOL', 'Phoenix', '142.32', '142.35', '3.5 bps', '+0.0004%', true, true],
  ['BTC', 'Pacifica', '97,412.0', '97,421.5', '4.0 bps', '+0.0010%', true, true],
  ['BTC', 'Phoenix', '97,409.5', '97,423.0', '3.5 bps', '-0.0003%', false, false],
  ['ETH', 'Pacifica', '3,618.40', '3,619.10', '4.0 bps', '+0.0008%', false, true],
  ['ETH', 'Phoenix', '3,618.55', '3,619.25', '3.5 bps', '+0.0006%', true, false],
] as const;

export default function Home() {
  return (
    <>
      <Motion />

      <noscript>
        <style>{'.preloader{display:none}'}</style>
      </noscript>
      <div className="preloader" data-preloader aria-hidden="true">
        <span className="preloader-word" data-word>
          Flume
        </span>
        <span className="preloader-count">
          Loading… <b data-count>0</b>
        </span>
      </div>

      <header className="nav" data-nav>
        <a className="nav-logo" href="#top" aria-label="Flume, back to top">
          <FlumeLogo className="logo logo--dark" theme="dark" height={28} />
          <FlumeLogo className="logo logo--light" theme="light" height={28} />
        </a>
        <nav className="nav-links" aria-label="Sections">
          <a href="#about" data-scramble>
            About
          </a>
          <a href="#how" data-scramble>
            How it works
          </a>
          <a href="#advantage" data-scramble>
            Advantage
          </a>
          <a href="#traders" data-scramble>
            Traders
          </a>
        </nav>
        {/* A native popover: it opens without script, closes on Esc or a click outside, and sits in the top layer. */}
        <span className="launch">
          <button type="button" className="btn btn--primary" popoverTarget="launch-menu">
            Launch app
            <svg className="chev" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div id="launch-menu" className="launch-menu" popover="auto">
            <a href={LINKS.mainnet}>
              <b>
                Mainnet <Arrow />
              </b>
              <span>Trade your own Pacifica and Phoenix accounts.</span>
            </a>
            <a href={LINKS.app}>
              <b>
                Paper <Arrow />
              </b>
              <span>Live books, simulated fills, no keys needed.</span>
            </a>
          </div>
        </span>
      </header>

      <main>
        {/* Scroll story: four scenes share one sticky stage over the WebGL canvas. */}
        <div className="story" data-story>
          <div className="stage">
            {/* First, so the tags and callouts paint over the leader instead of under it */}
            <svg className="leader" data-leader aria-hidden="true">
              <line />
              <rect width="10" height="10" />
            </svg>

            <section className="scene scene--hero" id="top">
              <div className="scene-foot">
                <Head as="h1" chip="Multi-venue terminal" a="One terminal" b="for Solana perps" />
                <div className="lede">
                  <p>
                    Every market order goes to the cheapest venue after fees. Flume never holds your funds or your
                    wallet&apos;s key. Try it on paper against the live books, or trade your own Pacifica and Phoenix
                    accounts on mainnet.
                  </p>
                  <div className="btn-row">
                    <a className="btn btn--primary" href={LINKS.app}>
                      Try paper mode <Arrow />
                    </a>
                    <a className="btn" href={LINKS.mainnet}>
                      Trade on mainnet <Arrow />
                    </a>
                  </div>
                </div>
              </div>
            </section>

            <section className="scene scene--about" id="about">
              <div className="scene-foot" data-block>
                <Head chip="Understanding" a="What is" b="Flume?" />
              </div>
              <div className="callouts">
                <Callout
                  anchor={B}
                  title="Smart order routing"
                  set="pick:1"
                  tags={[
                    [A, 'Venue A', 'All-in 142.4169'],
                    [B, 'Venue B · cheaper', 'All-in 142.3998', 'tag--on'],
                    [ME, 'Your order', 'Buy SOL · 250 USD', 'tag--below'],
                  ]}
                >
                  <p>
                    Every market order is priced on both books with taker fees, then sent to the cheaper venue. Each
                    decision is stored with both venues&apos; all-in quotes. Limit orders rest on Pacifica as post-only.
                  </p>
                  <small>Illustrative prices.</small>
                </Callout>
                <Callout
                  anchor={ME}
                  title="Agentic strategies"
                  set="slice:1"
                  tags={[
                    [A, 'Short', 'Funding higher'],
                    [B, 'Long', 'Funding lower', 'tag--on'],
                    [ME, 'Agentic plan', 'Matched slices', 'tag--below'],
                  ]}
                >
                  <p>
                    Plans on the Agentic page run on the server and keep trading after you close the tab. Agentic Trade
                    scalps one market your way, Delta-neutral pairs a long with a short, TWAP slices a large order.
                  </p>
                  <small>Strategies can lose money. The LLM only sizes or pauses Agentic Trade, never places an order.</small>
                </Callout>
                <Callout
                  anchor={GATE}
                  title="One limit, one Kill"
                  set="gauge:1,kill:1"
                  tags={[
                    [A, 'Venue A', 'Cancelled · closed'],
                    [B, 'Venue B', 'Cancelled · closed'],
                    [GATE, 'Daily loss limit', '100% · Kill', 'tag--on'],
                  ]}
                >
                  <p>
                    One daily loss limit across both venues. Kill cancels every order and closes every position on
                    both.
                  </p>
                </Callout>
              </div>
            </section>

            <section className="scene scene--how scene--light" id="how">
              <div className="center" data-block>
                <Head chip="How it works" a="Connect once" b="trade both" />
                <p>
                  Sign in with a Solana wallet, give Flume trading-only credentials you can revoke, and work both books
                  from one order ticket.
                </p>
              </div>
              <ol className="steps">
                {STEPS.map((s, i) => (
                  <li className="center" data-block key={s.tag}>
                    <span className="chip chip--num">
                      <b>0{i + 1}</b>
                      <span data-scramble>{s.tag}</span>
                    </span>
                    <h3 className="step-title">{s.title}</h3>
                    <p>{s.text}</p>
                  </li>
                ))}
              </ol>
            </section>

            <section className="scene scene--adv scene--light" id="advantage">
              <div className="scene-foot" data-block>
                <Head chip="Your advantage" a="Why traders" b="choose Flume" />
              </div>
              <div className="callouts">
                <Callout
                  anchor={ME}
                  title="Best price, with proof"
                  set="pick:1"
                  tags={[
                    [A, 'Venue A', 'Quote stored'],
                    [B, 'Venue B', 'Routed · quote stored', 'tag--on'],
                    [ME, 'Decision record', 'Both quotes · bps saved', 'tag--below'],
                  ]}
                >
                  <p>
                    Every market order, cheapest venue, after fees. Routing decisions keep both venues&apos; all-in
                    prices and the bps saved.
                  </p>
                  <small>Every record is on the terminal&apos;s Activity page.</small>
                </Callout>
                <Callout
                  anchor={ME}
                  title="Your wallet stays yours"
                  tags={[
                    [A, 'Your account', 'Revocable credential'],
                    [B, 'Your account', 'Revocable credential'],
                    [ME, 'Your wallet', 'Key stays with you', 'tag--on tag--below'],
                  ]}
                >
                  <p>
                    Flume never holds your funds or your wallet&apos;s key. It trades with credentials you can revoke
                    on each venue.
                  </p>
                </Callout>
                <Callout
                  anchor={WARN}
                  title="Hard limits first"
                  set="gauge:0.7"
                  tags={[
                    [A, 'Venue A', 'Same limit'],
                    [B, 'Venue B', 'Same limit'],
                    [WARN, '70%', 'Warning', 'tag--on'],
                    [GATE, '100%', 'Kill'],
                  ]}
                >
                  <p>
                    One limit. One Kill. Both venues. A warning at 70% of your daily loss limit, Kill at 100%. Kill
                    also fires if a venue holding your position stops sending prices.
                  </p>
                </Callout>
                <Callout
                  anchor={ME}
                  title="Real prices, play money"
                  tags={[
                    [A, 'Live book', 'Real prices'],
                    [B, 'Live book', 'Real prices'],
                    [ME, 'Paper order', 'Simulated fill', 'tag--on tag--below'],
                  ]}
                >
                  <p>
                    Paper mode runs the same engine on real live books with simulated fills, so you can try before
                    funding.
                  </p>
                </Callout>
              </div>
            </section>
          </div>
        </div>

        <section className="marquee" data-marquee aria-label="The Flume terminal">
          <div className="marquee-track" data-marquee-track aria-hidden="true">
            <FlumeLogo variant="wordmark" height={100} />
            <FlumeLogo variant="wordmark" height={100} />
            <FlumeLogo variant="wordmark" height={100} />
          </div>

          <figure className="terminal" data-ui data-terminal>
            <div className="terminal-bar">
              <FlumeLogo height={24} />
              <ul className="terminal-tabs">
                <li aria-current="page">Trade</li>
                <li>Agentic</li>
                <li>Venues</li>
                <li>Risk</li>
                <li>Activity</li>
              </ul>
              <span className="badge badge--warn">Paper</span>
              <span className="num">$2,000.00</span>
              <span className="btn-kill">Kill</span>
            </div>
            <div className="terminal-body">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Market</th>
                      <th>Venue</th>
                      <th>Bid</th>
                      <th>Ask</th>
                      <th>Taker fee</th>
                      <th>Funding / h</th>
                      <th>Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {MARKETS.map(([market, venue, bid, ask, fee, funding, bestBid, bestAsk]) => (
                      <tr key={market + venue}>
                        <td>{market}</td>
                        <td>{venue}</td>
                        <td className={bestBid ? 'num best' : 'num'}>{bid}</td>
                        <td className={bestAsk ? 'num best' : 'num'}>{ask}</td>
                        <td className="num">{fee}</td>
                        <td className={funding.startsWith('+') ? 'num pays' : 'num earns'}>{funding}</td>
                        <td>
                          <span className="badge badge--ok">Live</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="route">
                <h3>Where would this order go?</h3>
                <p className="route-order">
                  <span>SOL</span>
                  <span>Buy</span>
                  <span className="num">250 USD</span>
                </p>
                <dl>
                  <div>
                    <dt>Pacifica</dt>
                    <dd className="num">142.4169</dd>
                  </div>
                  <div className="route-best">
                    <dt>
                      Phoenix <span className="badge badge--cyan">Best</span>
                    </dt>
                    <dd className="num">142.3998</dd>
                  </div>
                </dl>
                <p className="route-proof">
                  Routed to Phoenix: <b className="num">1.2 bps</b> cheaper than Pacifica, fees included.
                </p>
              </div>
            </div>
            <figcaption>
              Illustrative figures, not live data. Taker fees are each venue&apos;s published base rate, checked 7
              December 2026.
            </figcaption>
          </figure>
        </section>

        <section className="traders" id="traders">
          <div className="cells" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="traders-head" data-reveal-group>
            <Head chip="Who it is for" a="Find your" b="fit" />
            <p data-reveal>
              Flume is built for people who trade perps on Solana and want both books without juggling two apps or
              handing over a wallet.
            </p>
            <a className="btn" href={LINKS.app} data-reveal>
              Try paper mode <Arrow />
            </a>
          </div>
          <div className="rail" data-rail tabIndex={0} role="region" aria-label="Trader segments, scroll sideways">
            <ol>
              {TRADERS.map((t, i) => (
                <li className="card" key={t.who}>
                  <span className="card-no">
                    Trader 0{i + 1}
                  </span>
                  <h3>{t.who}</h3>
                  <p>{t.text}</p>
                  {t.note && <small>{t.note}</small>}
                  <i className="card-ticks" aria-hidden="true" />
                </li>
              ))}
            </ol>
          </div>
          <span className="drag-badge" data-drag-badge aria-hidden="true">
            ← Drag →
          </span>
        </section>

        <section className="cta" id="start">
          <div className="cta-head" data-reveal-group>
            <h2 className="title">
              <span className="line">
                <span>Real prices,</span>
              </span>{' '}
              <span className="line">
                <span>play money.</span>
              </span>
            </h2>
            <p data-reveal>
              Try it before funding. Paper mode runs the same engine and screens against live Pacifica and Phoenix
              books, with simulated fills. Trading perps carries risk of loss.
            </p>
            <a className="btn btn--primary" href={LINKS.app} data-reveal>
              Try paper mode <Arrow />
            </a>
          </div>

          <div className="counter" data-counter>
            <span className="chip">
              <span data-counter-label>Venues routed</span>
            </span>
            <div className="digits" aria-hidden="true">
              {[0, 2].map((start, d) => (
                <span className="digit" key={d}>
                  <span className="reel" style={{ transform: `translateY(-${start * 10}%)` }}>
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                      <span key={n}>{n}</span>
                    ))}
                  </span>
                </span>
              ))}
            </div>
            <p className="sr-only">
              2 venues routed, a $50 default daily loss limit, 0 wallet keys held by Flume.
            </p>
          </div>

          <ol className="cta-steps">
            <li>
              <h3>Try paper mode</h3>
              <p>A paper balance on each venue, real books, no keys needed.</p>
            </li>
            <li>
              <h3>Connect your venues</h3>
              <p>
                On mainnet, sign in with your wallet and give Flume trading-only credentials, revocable on Pacifica
                and on Phoenix.
              </p>
            </li>
            <li>
              <h3>Route and control</h3>
              <p>Every market order to the cheaper venue, and one Kill for both.</p>
            </li>
          </ol>
        </section>
      </main>

      <footer className="footer" data-footer>
        <div className="footer-card">
          <div className="footer-brand">
            <FlumeLogo theme="light" height={32} />
            <p>
              Flume prices every market order on Pacifica and Phoenix and routes it to the cheaper venue. It never holds your
              funds or your wallet&apos;s key. Trading perps carries risk of loss.
            </p>
          </div>
          <nav aria-label="Explore">
            <h2>Explore</h2>
            <a href="#about">About</a>
            <a href="#how">How it works</a>
            <a href="#advantage">Advantage</a>
            <a href="#traders">Traders</a>
          </nav>
          <nav aria-label="Get started">
            <h2>Get started</h2>
            <a href={LINKS.app}>Paper mode</a>
            <a href={LINKS.mainnet}>Mainnet</a>
            {LINKS.demo !== '#' && <a href={LINKS.demo}>Pitch video</a>}
            <a href={LINKS.github}>GitHub</a>
            {LINKS.x !== '#' && <a href={LINKS.x}>X</a>}
          </nav>
          <div className="footer-legal">
            <span>© 2026 Flume</span>
            <span>Builder fees are switched off (0 bps) for the hackathon build.</span>
            <span>Built for the Solana Perps and Prediction Markets hackathon.</span>
          </div>
        </div>
      </footer>
    </>
  );
}

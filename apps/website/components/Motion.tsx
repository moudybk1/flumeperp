'use client';

import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import gsap from 'gsap';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { stage } from '@/lib/stage';

const Scene = dynamic(() => import('./Scene'), { ssr: false });

/*
 * The whole motion layer. The page is plain server-rendered HTML; this enhances it.
 * Without script (or with reduced motion) every section simply reads top to bottom.
 */

// Scroll story, in timeline seconds. One second = UNIT viewport heights of scroll.
const UNIT = 0.8;
const END = 12.9;

// at, camX, camY, camZ, lookX, lookY, lookZ, light, warp, shift, focus
const KEYS = [
  [0, 5, 8, 22, -1.6, -0.4, 0, 0, 0, 0, 0], // hero: every venue and the column
  [1, -1.5, 13, 16.5, 0, 0.25, -0.5, 0, 0, -0.18, 1], // about: two books and the column from above, clear of the callouts
  [3.6, 1.5, 12, 17, 0, 0.25, -0.5, 0, 0, -0.18, 1], // about: a slow drift round the figure
  [4.5, 12, 1.6, 0, -12, 1.6, 0, 1, 1, 0, 0], // how: the strands open and the camera flies through, scene turns light
  [8.4, 12, 1.6, 0, -12, 1.6, 0, 1, 1, 0, 0],
  [9.3, 1.5, 19, 14, 0, 0, -1.6, 1, 0, -0.18, 1], // advantage: the same figure in plan
  [END, -2, 17, 15.5, 0, 0, -1.6, 1, 0, -0.18, 1], // advantage: slow orbit
];
const key = (k: number[]) => ({
  camX: k[1],
  camY: k[2],
  camZ: k[3],
  lookX: k[4],
  lookY: k[5],
  lookZ: k[6],
  light: k[7],
  warp: k[8],
  shift: k[9],
  focus: k[10],
});

// Facts that rarely change: the loss limit is the terminal's default (apps/terminal/server/engine/risk.ts)
const FACTS: [string, number][] = [
  ['Venues routed', 2],
  ['Default daily loss limit, $', 50],
  ['Wallet keys held', 0],
];

const HIDDEN = { autoAlpha: 0, y: 28, filter: 'blur(10px)' };
const SHOWN = { autoAlpha: 1, y: 0, filter: 'blur(0px)' };

export default function Motion() {
  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger, ScrambleTextPlugin);
    gsap.config({ nullTargetWarn: false });
    ScrollTrigger.config({ ignoreMobileResize: true });

    const root = document.documentElement;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const one = (sel: string) => document.querySelector<HTMLElement>(sel);
    const all = (sel: string, scope: ParentNode = document) => Array.from(scope.querySelectorAll<HTMLElement>(sel));

    const cleanup: (() => void)[] = [];
    const on = (el: EventTarget, type: string, fn: (e: Event) => void) => {
      el.addEventListener(type, fn);
      cleanup.push(() => el.removeEventListener(type, fn));
    };

    // Remember each label, then decode it from noise on demand
    all('[data-scramble]').forEach((el) => {
      if (!el.dataset.scramble || el.dataset.scramble === 'true') el.dataset.scramble = el.textContent ?? '';
    });
    // No < or > in the noise: they become &lt; and &gt;, the label changes width and a link moves from under the pointer
    const scramble = (el: Element, text = el.getAttribute('data-scramble') ?? '') =>
      gsap.to(el, { duration: 0.8, overwrite: true, scrambleText: { text, chars: '01/_', speed: 0.5 } });
    cleanup.push(() => gsap.killTweensOf('[data-scramble], [data-counter-label], .reel, [data-rail]'));

    const ctx = gsap.context(() => {
      if (reduce) return;

      // Entrance: chip wipes in, headline lines rise, the rest fades up
      const enter = (scope: Element) => {
        const q = gsap.utils.selector(scope);
        return gsap
          .timeline({ defaults: { ease: 'power3.out' } })
          .fromTo(q('.chip'), { clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)', duration: 0.6 }, 0)
          .from(q('.line > span'), { yPercent: 110, duration: 1, stagger: 0.12 }, 0.05)
          .from(q('[data-reveal], .lede > *'), { y: 24, autoAlpha: 0, duration: 0.8, stagger: 0.08, clearProps: 'transform' }, 0.35);
      };

      // ── Preloader, then the hero entrance ────────────────────────────────
      const pre = one('[data-preloader]');
      const hero = one('.scene--hero');
      const intro = gsap.timeline();
      let t0 = 0;
      // Past 6s the CSS failsafe (globals.css .preloader) is already fading it out: let it finish, skip the intro
      if (pre && performance.now() < 6000) {
        pre.style.animation = 'none'; // script is alive: cancel the CSS failsafe
        const word = pre.querySelector('[data-word]');
        const count = pre.querySelector('[data-count]');
        const n = { v: 0 };
        ['Two venues', 'One terminal', 'Your keys'].forEach((text, i) =>
          intro.to(word, { duration: 0.7, scrambleText: { text, chars: '01', speed: 0.5 } }, i * 0.7),
        );
        intro
          .to(
            n,
            {
              v: 100,
              duration: 2.1,
              ease: 'power1.inOut',
              onUpdate: () => {
                if (count) count.textContent = String(Math.round(n.v));
              },
            },
            0,
          )
          .to(pre, { yPercent: -100, duration: 0.9, ease: 'power4.inOut' }, 2.2)
          .set(pre, { display: 'none' });
        t0 = 2.5;
      }
      if (hero) {
        intro
          .add(enter(hero), t0)
          .from('[data-nav] > *', { y: -20, autoAlpha: 0, duration: 0.8, stagger: 0.08, ease: 'power3.out', clearProps: 'transform' }, t0)
          .from(stage, { rush: 1.4, duration: 2.6, ease: 'power2.out' }, t0);
      }

      // ── Scroll story: one sticky stage, one scrubbed timeline ────────────
      const story = one('[data-story]');
      if (story && hero) {
        root.classList.add('story-on', 'in-story');
        story.style.height = `${(END * UNIT + 1) * 100}vh`;
        cleanup.push(() => {
          root.classList.remove('story-on', 'in-story');
          delete root.dataset.theme;
          story.style.height = '';
        });

        const tl = gsap.timeline({ defaults: { ease: 'none' } });

        // Camera, scene colour and flow speed between keyframes
        KEYS.slice(1).forEach((k, i) =>
          tl.fromTo(
            stage,
            key(KEYS[i]),
            { ...key(k), duration: k[0] - KEYS[i][0], ease: 'power1.inOut', immediateRender: false },
            KEYS[i][0],
          ),
        );

        // A block fades in at `from` and out before `to`; without `to` it stays
        const blocks: { el: HTMLElement; from: number; to: number }[] = [];
        const hold = (el: HTMLElement | null, from: number, to = Infinity) => {
          if (!el) return;
          gsap.set(el, HIDDEN);
          tl.fromTo(el, HIDDEN, { ...SHOWN, duration: 0.22, ease: 'power2.out', immediateRender: false }, from);
          if (to <= END) {
            tl.fromTo(
              el,
              SHOWN,
              { ...HIDDEN, y: -28, duration: 0.18, ease: 'power2.in', immediateRender: false },
              to - 0.18,
            );
          }
          blocks.push({ el, from, to });
        };
        // A callout brings its figure: the tags pinned to the scene and the scene state they label
        const figure = (el: HTMLElement, from: number, to: number) => {
          hold(el, from, to);
          for (let n = el.nextElementSibling; n?.matches('[data-tag]'); n = n.nextElementSibling)
            hold(n as HTMLElement, from, to);
          const on = Object.fromEntries((el.dataset.set?.split(',') ?? []).map((s) => [s.split(':')[0], +s.split(':')[1]]));
          const off = Object.fromEntries(Object.keys(on).map((k) => [k, 0]));
          if (!el.dataset.set) return;
          tl.fromTo(stage, off, { ...on, duration: 0.3, ease: 'power2.out', immediateRender: false }, from);
          if (to <= END)
            tl.fromTo(stage, on, { ...off, duration: 0.18, ease: 'power2.in', immediateRender: false }, to - 0.18);
        };
        // Where the story comes to rest: the hero, then the middle of every figure and step
        const stops = [0];
        // Lays a row of figures end to end and returns its first stop
        const run = (els: HTMLElement[], from: number, each: number, last: number) => {
          const first = stops.length;
          els.forEach((el, i) => {
            const start = from + i * each;
            const end = i === els.length - 1 ? last : start + each;
            figure(el, start, end);
            stops.push(end > END ? END : (start + end) / 2); // the figure that stays rests at the very end
          });
          return stops[first];
        };

        tl.fromTo(
          hero,
          { autoAlpha: 1, y: 0 },
          { autoAlpha: 0, y: -40, duration: 0.5, ease: 'power1.in', immediateRender: false },
          0.2,
        );
        // The nav links land on the first stop of their scene
        const jump: Record<string, number> = { '#top': 0 };
        hold(one('.scene--about .scene-foot'), 0.8, 3.65);
        jump['#about'] = run(all('.scene--about .callout'), 1.05, 0.85, 3.65);
        jump['#how'] = run(all('.scene--how .center'), 4.25, 0.83, 8.4);
        hold(one('.scene--adv .scene-foot'), 9);
        jump['#advantage'] = run(all('.scene--adv .callout'), 9.3, 0.9, Infinity);
        tl.set({}, {}, END);

        // Scroll drives the timeline, and never rests between two stops. Keys, touch and the scrollbar
        // scroll natively: once they are still the page glides on to the next stop in the direction of travel
        const st = ScrollTrigger.create({
          animation: tl,
          trigger: story,
          start: 'top top',
          end: 'bottom bottom',
          scrub: 0.6,
          snap: {
            snapTo: stops.map((t) => t / END),
            inertia: false, // the next stop, never the one after
            delay: 0.1,
            duration: { min: 0.5, max: 0.9 },
            ease: 'power2.out',
          },
        });

        // A wheel or trackpad gesture is one move: a single eased run to the next stop. Left to native
        // scrolling it stopped part-way, waited for the snap, then moved again.
        const px = (t: number) => Math.round(st.start + ((st.end - st.start) * t) / END); // where a stop sits on the page
        const pos = { y: 0 };
        let glide: gsap.core.Tween | undefined;
        // One move to the next stop, down or up. `fresh` is false for the tail of a gesture already handled
        const step = (e: Event, down: boolean, fresh: boolean) => {
          const y = window.scrollY;
          const below = y - st.end > 2; // the story has started to leave the screen
          if (below && (down || y - st.end > window.innerHeight / 2)) return;
          const next = down ? stops.find((t) => px(t) > y + 2) : stops.filter((t) => px(t) < y - 2).pop();
          const free = !glide?.isActive() && (fresh || below); // scrolling back up into the story lands on its last stop
          if (next === undefined && free) return; // first or last stop: the page scrolls on as usual
          e.preventDefault();
          if (next === undefined || !free) return;
          pos.y = y;
          glide = gsap.to(pos, {
            y: px(next),
            duration: 0.6 + (0.45 * Math.abs(px(next) - y)) / (UNIT * window.innerHeight), // longer runs take a little longer
            ease: below ? 'power2.out' : 'power1.inOut', // from below the page is already moving: carry on, then settle
            onUpdate: () => window.scrollTo({ top: pos.y, behavior: 'instant' }),
          });
        };
        let wheelAt = 0;
        let wheelSize = 0;
        const onWheel = (e: WheelEvent) => {
          const size = Math.abs(e.deltaY);
          // A trackpad keeps sending its fading momentum: only a pause or a harder push is a new gesture
          const fresh = e.timeStamp - wheelAt > 120 || size > wheelSize + 1;
          wheelAt = e.timeStamp;
          wheelSize = size;
          if (e.ctrlKey || size <= Math.abs(e.deltaX)) return; // pinch zoom, sideways swipe
          step(e, e.deltaY > 0, fresh);
        };
        // Paging keys too: a page jump passed over the figures that sit less than a screen apart
        const PAGING: Record<string, boolean> = { PageDown: true, ArrowDown: true, PageUp: false, ArrowUp: false };
        const onKey = (e: KeyboardEvent) => {
          if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
          if ((e.target as Element).closest?.('input, textarea, select, button, [contenteditable]')) return;
          const down = e.key === ' ' ? !e.shiftKey : PAGING[e.key];
          if (down !== undefined) step(e, down, true);
        };
        window.addEventListener('wheel', onWheel, { passive: false });
        window.addEventListener('keydown', onKey);
        cleanup.push(() => {
          window.removeEventListener('wheel', onWheel);
          window.removeEventListener('keydown', onKey);
          glide?.kill();
        });

        // Per frame: nav theme, label decoding, the tags and the callout leader
        const pinned = (sel: string) =>
          blocks
            .filter((b) => b.el.matches(sel))
            .map((b) => ({ ...b, at: (b.el.dataset.anchor ?? '0,0,0').split(',').map(Number) }));
        const callouts = pinned('[data-callout]');
        const tags = pinned('[data-tag]');
        const leader = one('[data-leader]');
        const line = leader?.querySelector('line');
        const dot = leader?.querySelector('rect');
        const footer = one('[data-footer]');
        const live = new Set<HTMLElement>();
        let current: HTMLElement | undefined;

        const tick = () => {
          const time = tl.time();

          const bottom = story.getBoundingClientRect().bottom;
          const light = (stage.light > 0.5 && bottom > 56) || (!!footer && footer.getBoundingClientRect().top < 56);
          if ((root.dataset.theme === 'light') !== light) root.dataset.theme = light ? 'light' : 'dark';
          // Clear glass only while the stage is pinned: once it scrolls away its headline slides up under the bar
          root.classList.toggle('in-story', bottom > window.innerHeight);

          for (const b of blocks) {
            const shown = time >= b.from && time < b.to;
            if (shown && !live.has(b.el)) {
              live.add(b.el);
              all('[data-scramble]', b.el).forEach((el) => scramble(el));
            } else if (!shown) live.delete(b.el);
          }

          const project = stage.project;
          if (!project) return;
          for (const t of tags) {
            if (time < t.from || time > t.to) continue;
            const [x, y] = project(t.at[0], t.at[1], t.at[2]);
            t.el.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
          }
          const c = callouts.find((b) => time >= b.from + 0.1 && time < b.to - 0.1);
          if (c?.el !== current) {
            current = c?.el;
            leader?.classList.toggle('on', !!current);
          }
          if (c && line && dot) {
            const [x, y] = project(c.at[0], c.at[1], c.at[2]);
            const r = c.el.getBoundingClientRect();
            line.setAttribute('x1', String(x));
            line.setAttribute('y1', String(y));
            line.setAttribute('x2', String(r.left));
            line.setAttribute('y2', String(gsap.utils.clamp(r.top + 9, r.bottom - 9, y))); // leave the card level with the point
            dot.setAttribute('transform', `translate(${x} ${y}) rotate(45) translate(-5 -5)`);
          }
        };
        gsap.ticker.add(tick);
        cleanup.push(() => gsap.ticker.remove(tick));

        // Section links: story scenes are scroll positions, not elements
        on(document, 'click', (e) => {
          const m = e as MouseEvent;
          if (m.button !== 0 || m.metaKey || m.ctrlKey || m.shiftKey || m.altKey) return; // new tab or window
          const hash = (e.target as Element).closest?.('a[href^="#"]')?.getAttribute('href');
          if (!hash) return;
          e.preventDefault();
          const target = hash.length > 1 ? document.querySelector(hash) : null;
          let top: number | undefined;
          if (hash in jump) top = px(jump[hash]);
          else if (target) top = target.getBoundingClientRect().top + window.scrollY;
          if (top !== undefined) window.scrollTo({ top, behavior: 'smooth' });
        });
      }

      // ── Wordmark marquee and the terminal rising under it ────────────────
      gsap.fromTo(
        '[data-marquee-track]',
        { xPercent: 2 },
        {
          xPercent: -42,
          ease: 'none',
          scrollTrigger: { trigger: '[data-marquee]', start: 'top bottom', end: 'bottom top', scrub: 0.6 },
        },
      );
      gsap.from('[data-terminal]', {
        y: 140,
        ease: 'none',
        scrollTrigger: { trigger: '[data-marquee]', start: 'top 70%', end: 'center center', scrub: 0.6 },
      });

      // ── Entrances for the sections in normal flow ────────────────────────
      all('[data-reveal-group]').forEach((el) =>
        ScrollTrigger.create({ trigger: el, start: 'top 78%', once: true, animation: enter(el) }),
      );
      const rise = all('.card, .counter, .cta-steps > li, .footer-card');
      gsap.set(rise, { y: 40, autoAlpha: 0 });
      ScrollTrigger.batch(rise, {
        start: 'top 92%',
        once: true,
        onEnter: (els) => gsap.to(els, { y: 0, autoAlpha: 1, duration: 0.9, stagger: 0.09, ease: 'power3.out' }),
      });

      // ── Rolling counter: cycles through facts while on screen ────────────
      const counter = one('[data-counter]');
      const label = counter?.querySelector('[data-counter-label]');
      if (counter && label) {
        const reels = all('.reel', counter);
        const digit = (n: number, d: number) => -10 * (d ? n % 10 : Math.floor(n / 10));
        gsap.set(reels, { y: 0, yPercent: (d: number) => digit(FACTS[0][1], d) }); // take over the server transform
        const show = (i: number) => {
          scramble(label, FACTS[i][0]);
          reels.forEach((r, d) =>
            gsap.to(r, { yPercent: digit(FACTS[i][1], d), duration: 1.2, ease: 'power3.inOut', overwrite: true }),
          );
        };
        const loop = gsap.timeline({
          repeat: -1,
          scrollTrigger: { trigger: counter, start: 'top 85%', end: 'bottom top', toggleActions: 'play pause resume pause' },
        });
        FACTS.forEach((_, i) => loop.call(show, [(i + 1) % FACTS.length], (i + 1) * 2.8));
      }

      document.fonts?.ready.then(() => ScrollTrigger.refresh());
    });

    // ── Controls (these work with reduced motion too) ──────────────────────
    all('.nav-links a').forEach((a) => on(a, 'pointerenter', () => !reduce && scramble(a)));

    // Carousel: native horizontal scroll, plus drag with a little throw for mice
    const rail = one('[data-rail]');
    const badge = one('[data-drag-badge]');
    if (rail) {
      let down = false;
      let startX = 0;
      let startLeft = 0;
      let lastX = 0;
      let vx = 0;
      on(rail, 'pointerdown', (e) => {
        const p = e as PointerEvent;
        if (p.pointerType !== 'mouse') return;
        down = true;
        startX = lastX = p.clientX;
        startLeft = rail.scrollLeft;
        vx = 0;
        gsap.killTweensOf(rail);
        rail.setPointerCapture(p.pointerId);
        rail.classList.add('dragging');
      });
      on(rail, 'pointermove', (e) => {
        const p = e as PointerEvent;
        if (badge) badge.style.transform = `translate(${p.clientX + 16}px, ${p.clientY + 16}px)`;
        if (!down) return;
        vx = p.clientX - lastX;
        lastX = p.clientX;
        rail.scrollLeft = startLeft - (p.clientX - startX);
      });
      const release = () => {
        if (!down) return;
        down = false;
        rail.classList.remove('dragging');
        gsap.to(rail, { scrollLeft: rail.scrollLeft - vx * 14, duration: 0.9, ease: 'power3.out' });
      };
      on(rail, 'pointerup', release);
      on(rail, 'pointercancel', release);
      on(rail, 'pointerenter', (e) => (e as PointerEvent).pointerType === 'mouse' && badge?.classList.add('on'));
      on(rail, 'pointerleave', () => badge?.classList.remove('on'));
    }

    return () => {
      cleanup.forEach((fn) => fn());
      ctx.revert();
    };
  }, []);

  return <Scene />;
}

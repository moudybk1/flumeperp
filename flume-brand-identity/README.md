# Flume — Complete Brand Identity Package (v1.1)

Welcome to the official, production-ready **Flume Brand Identity Kit**. Every visual asset, vector mark, design token, UI guideline, marketing template, and compliance rule inside this archive is engineered specifically for **Flume**—the multi-venue trading terminal for Solana perpetual futures across Pacifica and Phoenix.

---

## Package Directory Structure

```text
flume-brand-identity/
├── README.md                                        # Package index & integration guide
├── 01-brand-book/
│   ├── Flume-Brand-Identity-Guidelines.pdf          # Complete visual Brand Identity Book (PDF)
│   └── Flume-Brand-Identity-Guidelines.md           # Full searchable Markdown brand book
├── 02-logos/
│   ├── svg/                                         # 13 mathematically exact vector SVGs (stacked, horizontal, icon, mono, wordmark, badge)
│   ├── png/                                         # High-resolution 1024px–2048px transparent & solid-bg PNGs
│   └── reference-boards/                            # Approved primary concept & visual system board
├── 03-web-and-favicons/
│   ├── favicon.svg                                  # Drop-in replacement for web/favicon.svg
│   ├── favicon.ico                                  # Multi-size ICO (16x16, 32x32, 48x48)
│   ├── favicon-16x16.png / favicon-32x32.png
│   ├── apple-touch-icon.png                         # 180x180 iOS home screen icon
│   ├── android-chrome-192x192.png / 512x512.png
│   ├── site.webmanifest                             # Web app manifest (#0A0D12 theme)
│   └── html-head-snippet.html                       # Ready-to-paste <head> metadata & OG tags
├── 04-design-system/
│   ├── tokens.json                                  # W3C Design Tokens (colors, type, radii, spacing, motion)
│   ├── flume-tokens.css                             # Drop-in CSS variables & core components for web/src/styles.css
│   ├── tailwind.preset.js                           # Optional Tailwind preset for marketing/docs sites
│   ├── FlumeLogo.tsx                                # Strict TypeScript React 19 vector logo component
│   ├── ui-component-specs.md                        # Screen-by-screen UI spec for all 7 Flume screens
│   └── accessibility-and-contrast.md                # WCAG AA/AAA contrast audit & NFR-9 rules
├── 05-social-and-marketing/
│   ├── x-twitter-header-1500x500.png                # X / Twitter banner
│   ├── x-twitter-avatar-800x800.png                 # X / Discord / GitHub avatar
│   ├── github-social-preview-1280x640.png           # GitHub repository social preview
│   ├── og-image-1200x630.png                        # OpenGraph web link card
│   ├── hackathon-thumbnail-1920x1080.png            # 16:9 Demo video thumbnail
│   └── pitch-deck-cover-1920x1080.png               # 16:9 Pitch deck title slide
└── 06-voice-copy-and-compliance/
    ├── brand-voice-and-messaging.md                 # Positioning, voice principles, 5 pillars, segment messaging
    ├── security-wording-compliance.md               # Mandatory custody & risk wording rules
    └── ui-microcopy-dictionary.md                   # Standardized UI messages, errors, empty states, Kill copy
```

---

## Quick Integration into the `flume/` Repository

1. **Favicon & Web Metadata:** Copy `03-web-and-favicons/favicon.svg` directly to `web/favicon.svg` and paste `html-head-snippet.html` into `web/index.html`.
2. **Design Tokens:** Import or merge `04-design-system/flume-tokens.css` at the top of `web/src/styles.css`.
3. **Header Logo Component:** Copy `04-design-system/FlumeLogo.tsx` into `web/src/components/flume-logo.tsx` and render `<FlumeLogo variant="horizontal" theme="dark" height={24} />` inside the global header.
4. **GitHub & Social Launch:** Upload `05-social-and-marketing/github-social-preview-1280x640.png` in GitHub Settings -> General -> Social Preview, and use the `x-twitter-*` and `hackathon-thumbnail-1920x1080.png` files for the launch thread and demo video.
5. **Copy Compliance:** Before shipping UI strings or social posts, run a final check against `06-voice-copy-and-compliance/security-wording-compliance.md`.

# Flume website

The marketing site for Flume, built with Next.js 16. Its centrepiece is a three.js scene of order flow
leaving several venues and winding into one column, with GSAP moving the camera as you scroll.

```bash
npm install
npm run dev
```

It serves on http://localhost:3000. `npm run build` makes a production build and `npm run lint` runs
ESLint. Every outbound link is in `lib/site.ts`. The demo video and the X profile are still `#`
placeholders, and the footer leaves a `#` link out until it has a real address.

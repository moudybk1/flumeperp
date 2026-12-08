import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono, Space_Grotesk } from 'next/font/google';
import { SITE_URL } from '@/lib/site';
import './globals.css';

// Brand type system: Space Grotesk (display), Inter (interface), JetBrains Mono (data).
const display = Space_Grotesk({ subsets: ['latin'], weight: ['600', '700'], variable: '--font-space' });
const ui = Inter({ subsets: ['latin'], variable: '--font-inter' });
const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '600', '700'], variable: '--font-jetbrains' });

const title = 'Flume | One Terminal for Solana Perps';

export const metadata: Metadata = {
  metadataBase: SITE_URL ? new URL(SITE_URL) : null,
  title,
  description:
    "Trade Pacifica and Phoenix perpetual futures from one screen, every market order routed to the cheaper venue after fees. Paper mode and mainnet are live, with agentic strategies, TWAP, delta-neutral pairs and one Kill for both venues. Flume never holds your funds or your wallet's key.",
  manifest: '/site.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
    ],
    shortcut: '/favicon.ico',
    apple: { url: '/apple-touch-icon.png', sizes: '180x180' },
  },
  openGraph: {
    type: 'website',
    siteName: 'Flume',
    title,
    description:
      'Every market order, cheapest venue, after fees, across Pacifica and Phoenix. Try it in paper mode on live books, then trade on mainnet.',
    images: [{ url: '/og-image-1200x630.png', width: 1200, height: 630 }],
  },
  twitter: {
    card: 'summary_large_image',
    title,
    description:
      'Two Solana perpetual futures books, one order ticket, your keys. Real prices, play money: paper mode is live.',
    images: ['/og-image-1200x630.png'],
  },
};

export const viewport: Viewport = { themeColor: '#0A0D12', colorScheme: 'dark' };

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${display.variable} ${ui.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}

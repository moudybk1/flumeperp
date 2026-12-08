// Every outbound link on the site. A '#' link is left out of the footer until it has a real address.
export const LINKS = {
  app: 'https://app.eflume.xyz', // hosted paper-mode terminal
  mainnet: 'https://mainnet.eflume.xyz', // hosted mainnet terminal: real funds on the user's own venue accounts
  github: 'https://github.com/moudybk1/flumeperp', // public repository
  demo: 'https://www.youtube.com/watch?v=tMF52GScyvk', // pitch video
  x: '#', // X / Twitter profile
};

// The production site: absolute URLs in metadata (og:image) point here. NEXT_PUBLIC_SITE_URL overrides it.
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://eflume.xyz';

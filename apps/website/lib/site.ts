// Every outbound link on the site. Replace the '#' values before launch.
export const LINKS = {
  app: 'https://app.eflume.xyz', // hosted paper-mode terminal
  github: 'https://github.com/moudybk1/flumeperp', // public repository
  demo: '#', // demo video
  x: '#', // X / Twitter profile
};

// The production site: absolute URLs in metadata (og:image) point here. NEXT_PUBLIC_SITE_URL overrides it.
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://eflume.xyz';

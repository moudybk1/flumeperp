/** @type {import('tailwindcss').Config} */
// Optional Tailwind CSS preset for Flume landing pages, docs, or marketing sites.
module.exports = {
  theme: {
    extend: {
      colors: {
        flume: {
          obsidian: '#0A0D12',
          titanium: '#F4F6F9',
          cyan: '#00D4FF',
          'cyan-hover': '#33DDFF',
          surface: '#11161F',
          elevated: '#161D29',
          hover: '#1B2433',
          border: '#1D2533',
          'border-strong': '#2A3649',
          secondary: '#A9B4C6',
          muted: '#7B879B',
          ok: '#16C784',
          warn: '#F59E0B',
          danger: '#EF4444',
        },
      },
      fontFamily: {
        display: ['Space Grotesk', 'Inter', 'system-ui', 'sans-serif'],
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      borderRadius: {
        xs: '4px',
        sm: '6px',
        md: '8px',
        lg: '12px',
      },
    },
  },
};

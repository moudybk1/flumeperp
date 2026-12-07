import type { SVGProps } from 'react';

export type FlumeLogoVariant = 'horizontal' | 'stacked' | 'icon' | 'wordmark';
export type FlumeLogoTheme = 'dark' | 'light' | 'mono-white' | 'mono-black';

export interface FlumeLogoProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  variant?: FlumeLogoVariant;
  theme?: FlumeLogoTheme;
  height?: number;
}

const ICON_OUTER =
  'M 4 112 A 100 100 0 0 1 104 12 L 172 12 L 159.2 32 L 104 32 A 80 80 0 0 0 24 112 Z';
const ICON_INNER =
  'M 34 112 A 70 70 0 0 1 104 42 L 152.8 42 L 140.0 62 L 104 62 A 50 50 0 0 0 54 112 Z';

const WORDMARK_PATHS: readonly string[] = [
  'M 0 60 L 0 13 Q 0 0 13 0 L 56 0 L 49.5 11.5 L 14.5 11.5 Q 11.5 11.5 11.5 14.5 L 11.5 25 L 47.5 25 L 41 36.5 L 11.5 36.5 L 11.5 60 Z',
  'M 68 0 L 79.5 0 L 79.5 45.5 Q 79.5 48.5 82.5 48.5 L 122 48.5 L 122 60 L 81 60 Q 68 60 68 47 Z',
  'M 134 0 L 145.5 0 L 145.5 44.5 Q 145.5 48.5 149.5 48.5 L 178.5 48.5 Q 182.5 48.5 182.5 44.5 L 182.5 0 L 194 0 L 194 46 Q 194 60 180 60 L 148 60 Q 134 60 134 46 Z',
  'M 208 60 L 208 0 L 220.5 0 L 243 35.5 L 265.5 0 L 278 0 L 278 60 L 266.5 60 L 266.5 19.5 L 246.5 50.5 L 239.5 50.5 L 219.5 19.5 L 219.5 60 Z',
  'M 292 47 L 292 13 Q 292 0 305 0 L 348 0 L 348 11.5 L 306.5 11.5 Q 303.5 11.5 303.5 14.5 L 303.5 24.25 L 342 24.25 L 342 35.75 L 303.5 35.75 L 303.5 45.5 Q 303.5 48.5 306.5 48.5 L 348 48.5 L 348 60 L 305 60 Q 292 60 292 47 Z',
];

function resolveColors(theme: FlumeLogoTheme): { primary: string; accent: string } {
  switch (theme) {
    case 'light':
      return { primary: '#0A0D12', accent: '#00D4FF' };
    case 'mono-white':
      return { primary: '#FFFFFF', accent: '#FFFFFF' };
    case 'mono-black':
      return { primary: '#0A0D12', accent: '#0A0D12' };
    case 'dark':
    default:
      return { primary: '#F4F6F9', accent: '#00D4FF' };
  }
}

/**
 * Production vector Flume logo component.
 * Compatible with React 19 + TypeScript 5.9 (strict, erasableSyntaxOnly, verbatimModuleSyntax).
 */
export function FlumeLogo({
  variant = 'horizontal',
  theme = 'dark',
  height = 28,
  ...rest
}: FlumeLogoProps) {
  const { primary, accent } = resolveColors(theme);

  if (variant === 'icon') {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 200 200"
        height={height}
        width={height}
        fill="none"
        role="img"
        aria-label="Flume"
        {...rest}
      >
        <g transform="translate(16,42) scale(0.96)">
          <path d={ICON_OUTER} fill={primary} />
          <path d={ICON_INNER} fill={accent} />
        </g>
      </svg>
    );
  }

  if (variant === 'wordmark') {
    const width = Math.round((height * 400) / 100);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 400 100"
        height={height}
        width={width}
        fill="none"
        role="img"
        aria-label="Flume"
        {...rest}
      >
        <g transform="translate(26,20)">
          {WORDMARK_PATHS.map((d, i) => (
            <path key={i} d={d} fill={primary} />
          ))}
        </g>
      </svg>
    );
  }

  if (variant === 'stacked') {
    const width = Math.round((height * 512) / 390);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 512 390"
        height={height}
        width={width}
        fill="none"
        role="img"
        aria-label="Flume"
        {...rest}
      >
        <g transform="translate(132,42) scale(1.48)">
          <path d={ICON_OUTER} fill={primary} />
          <path d={ICON_INNER} fill={accent} />
        </g>
        <g transform="translate(56,266) scale(1.15)">
          {WORDMARK_PATHS.map((d, i) => (
            <path key={i} d={d} fill={primary} />
          ))}
        </g>
      </svg>
    );
  }

  const width = Math.round((height * 640) / 140);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 640 140"
      height={height}
      width={width}
      fill="none"
      role="img"
      aria-label="Flume"
      {...rest}
    >
      <g transform="translate(24,22) scale(0.84)">
        <path d={ICON_OUTER} fill={primary} />
        <path d={ICON_INNER} fill={accent} />
      </g>
      <g transform="translate(204,46) scale(1.15)">
        {WORDMARK_PATHS.map((d, i) => (
          <path key={i} d={d} fill={primary} />
        ))}
      </g>
    </svg>
  );
}

import type { ReactNode, SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Stroke({ size = 20, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Colours come from CSS (.logo-mark / .logo-ink) so the mark follows the theme. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect className="logo-mark" x="1" y="1" width="26" height="26" rx="7" />
      <g className="logo-ink">
        <circle cx="9" cy="14" r="3" />
        <circle cx="19" cy="9" r="3" />
        <circle cx="19" cy="19" r="3" />
        <path d="M12 14 L16 9.5 M12 14 L16 18.5" fill="none" strokeWidth="1.6" />
      </g>
    </svg>
  );
}

/* Navigation icons drawn on a 24px grid (rail, top bar). */
function Line({ size = 20, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const FolderIcon = (p: IconProps) => (
  <Line {...p}>
    <path d="M3 7.5V6a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.6.8L11.5 6.5H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M3 10h18" />
  </Line>
);
export const PlusIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M10 4v12M4 10h12" />
  </Stroke>
);
export const NewProjectIcon = (p: IconProps) => (
  <Line {...p}>
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <path d="M12 8v8M8 12h8" />
  </Line>
);
export const BellIcon = (p: IconProps) => (
  <Line {...p}>
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </Line>
);
/** Two people: Staff. */
export const StaffIcon = (p: IconProps) => (
  <Line {...p}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
    <path d="M15.5 4.6a3.5 3.5 0 0 1 0 6.8" />
    <path d="M18 14.2a6.5 6.5 0 0 1 3.5 5.8" />
  </Line>
);
/** A key: API connections. */
export const KeyIcon = (p: IconProps) => (
  <Line {...p}>
    <circle cx="7.5" cy="15.5" r="4.5" />
    <path d="M10.7 12.3 20 3M16 7l3 3M18.5 4.5l2 2" />
  </Line>
);
/** A toothed cog: settings. (Not a sun; the theme toggle has its own icons.) */
export const GearIcon = (p: IconProps) => (
  <Line {...p}>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </Line>
);
export const SunIcon = (p: IconProps) => (
  <Line {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </Line>
);
export const MoonIcon = (p: IconProps) => (
  <Line {...p}>
    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
  </Line>
);
export const MonitorIcon = (p: IconProps) => (
  <Line {...p}>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </Line>
);
export const CloseIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M5 5l10 10M15 5L5 15" />
  </Stroke>
);
export const CheckIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M4 10l4 4 8-8" />
  </Stroke>
);
export const FitIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
  </Stroke>
);
export const ZoomInIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M10 4v12M4 10h12" />
  </Stroke>
);
export const ZoomOutIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M4 10h12" />
  </Stroke>
);
export const AttachIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M12.5 5l-6 6a2.3 2.3 0 0 0 3.3 3.3l6.5-6.5a4 4 0 0 0-5.7-5.7L4 8.7" />
  </Stroke>
);
export const BranchIcon = (p: IconProps) => (
  <Stroke {...p}>
    <circle cx="6" cy="5" r="2" />
    <circle cx="6" cy="15" r="2" />
    <circle cx="14" cy="8" r="2" />
    <path d="M6 7v6M14 10c0 3-4 3-8 4" />
  </Stroke>
);
export const ExternalIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M11 4h5v5M16 4l-7 7M14 12v4H4V6h4" />
  </Stroke>
);
export const TrashIcon = (p: IconProps) => (
  <Stroke {...p}>
    <path d="M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10" />
  </Stroke>
);

/* Canvas node glyphs (32px box). They draw in currentColor; pass a CSS colour (e.g. a var) to tint. */
function Glyph({ size = 28, color, children }: { size?: number; color?: string; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      style={color ? { color } : undefined}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const BriefGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <path d="M9 4h11l5 5v19H9z" />
    <path d="M13 15h8M13 19h8M13 23h5" />
  </Glyph>
);
export const RobotGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <rect x="6" y="11" width="20" height="14" rx="4" />
    <path d="M16 5v6M12 18h.01M20 18h.01" />
  </Glyph>
);
export const FlaskGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <path d="M12 4h8M13 4v8l-6 12a2 2 0 0 0 2 3h14a2 2 0 0 0 2-3l-6-12V4" />
    <path d="M10 20h12" />
  </Glyph>
);
export const ReviewGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <circle cx="14" cy="14" r="8" />
    <path d="M20 20l7 7M10.5 14l2.5 2.5 4.5-4.5" />
  </Glyph>
);
export const MergeGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <circle cx="9" cy="7" r="3" />
    <circle cx="9" cy="25" r="3" />
    <circle cx="23" cy="16" r="3" />
    <path d="M9 10v12M9 10c0 6 6 6 11 6" />
  </Glyph>
);
export const FlagGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <path d="M8 28V5M8 6h15l-3 5 3 5H8" />
  </Glyph>
);
export const PersonGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <circle cx="16" cy="11" r="5" />
    <path d="M6 27c1.5-5 5.5-8 10-8s8.5 3 10 8" />
  </Glyph>
);
export const SparkGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <path d="M16 4l2.8 9.2L28 16l-9.2 2.8L16 28l-2.8-9.2L4 16l9.2-2.8z" />
  </Glyph>
);
export const GithubGlyph = ({ color, size }: { color?: string; size?: number }) => (
  <Glyph color={color} size={size}>
    <circle cx="10" cy="8" r="3" />
    <circle cx="10" cy="24" r="3" />
    <circle cx="23" cy="13" r="3" />
    <path d="M10 11v10M23 16c0 4-6 4-12 6" />
  </Glyph>
);
export const Spinner = ({ size = 14, color = 'var(--working)' }: { size?: number; color?: string }) => (
  <svg
    className="spin"
    width={size}
    height={size}
    viewBox="0 0 14 14"
    fill="none"
    stroke="currentColor"
    style={{ color }}
    strokeWidth="2"
    aria-hidden="true"
  >
    <path d="M7 1.5a5.5 5.5 0 1 1-5.5 5.5" />
  </svg>
);

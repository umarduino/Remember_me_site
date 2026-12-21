import type { CSSProperties, ReactNode, SVGProps } from 'react'

type IconProps = Omit<SVGProps<SVGSVGElement>, 'width' | 'height' | 'children'> & {
  size?: number
  strokeWidth?: number
}

function Svg({ size = 20, strokeWidth = 1.7, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

/**
 * The shipped app icon: a hand-drawn bloom on warm paper.
 * Used as the brand mark so the header and the installed app share one logo.
 */
export function AppMark({ size = 30, className, style }: { size?: number; className?: string; style?: CSSProperties }) {
  const petals = [0, 60, 120, 180, 240, 300]
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={className}
      style={style}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="512" height="512" rx="110" fill="#FFFDD0" />
      <path d="M256 320 Q230 370 220 420" fill="none" stroke="#5A8A6A" strokeWidth="14" strokeLinecap="round" />
      <ellipse cx="208" cy="388" rx="40" ry="18" transform="rotate(-40 208 388)" fill="#8AB49A" />
      <ellipse cx="212" cy="392" rx="28" ry="10" transform="rotate(-40 212 392)" fill="#5A8A6A" />
      <g transform="translate(256 240)">
        {petals.map(angle => (
          <g key={angle} transform={`rotate(${angle})`}>
            <ellipse cx="0" cy="-88" rx="30" ry="60" fill="#D4848A" />
            <ellipse cx="0" cy="-88" rx="18" ry="42" fill="#E8A0A8" />
          </g>
        ))}
      </g>
      <circle cx="256" cy="240" r="38" fill="#F6C95E" />
      <circle cx="256" cy="230" r="5" fill="#C8960A" />
      <circle cx="246" cy="244" r="4" fill="#C8960A" />
      <circle cx="266" cy="244" r="4" fill="#C8960A" />
      <circle cx="256" cy="256" r="4" fill="#C8960A" />
      <circle cx="240" cy="236" r="3" fill="#C8960A" />
      <circle cx="272" cy="236" r="3" fill="#C8960A" />
    </svg>
  )
}

export function SprigMark(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 21V8.6" />
      <path d="M12 15.1c-2.5.4-4.4-.9-4.9-3.3 2.5-.6 4.5.6 4.9 3.3Z" />
      <path d="M12 12.1c.2-2.5 1.8-4.1 4.3-4.3.2 2.5-1.3 4.2-4.3 4.3Z" />
      <path d="M12 18.7c2 0 3.4-1 3.9-3-2.1-.3-3.6.8-3.9 3Z" />
      <path d="M12 8.6c-1.6 0-2.8-.9-3.1-2.4 1.7-.2 2.8.7 3.1 2.4Z" />
    </Svg>
  )
}

export function PencilIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 20l4.3-1.1L18.9 8.3a2.1 2.1 0 0 0-3-3L5.3 15.9 4 20Z" />
      <path d="M13.9 7.3l2.8 2.8" />
    </Svg>
  )
}

export function BloomIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <ellipse cx="12" cy="7.3" rx="2.1" ry="3" />
      <ellipse cx="12" cy="7.3" rx="2.1" ry="3" transform="rotate(72 12 12)" />
      <ellipse cx="12" cy="7.3" rx="2.1" ry="3" transform="rotate(144 12 12)" />
      <ellipse cx="12" cy="7.3" rx="2.1" ry="3" transform="rotate(216 12 12)" />
      <ellipse cx="12" cy="7.3" rx="2.1" ry="3" transform="rotate(288 12 12)" />
      <circle cx="12" cy="12" r="1.4" />
    </Svg>
  )
}

export function PagesIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="6.2" y="3.8" width="11.6" height="16.4" rx="2.4" />
      <path d="M9.2 8.2h5.6M9.2 11.7h5.6M9.2 15.2h3.4" />
    </Svg>
  )
}

export function MoonIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M20.2 13.3A8.4 8.4 0 1 1 10.7 3.8a6.6 6.6 0 0 0 9.5 9.5Z" />
    </Svg>
  )
}

export function SunIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3.8" />
      <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
    </Svg>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="6.2" />
      <path d="M15.6 15.6L20 20" />
    </Svg>
  )
}

export function CalendarIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.8" y="5.4" width="16.4" height="14.8" rx="2.4" />
      <path d="M8 3.6v3.4M16 3.6v3.4M3.8 10.2h16.4" />
    </Svg>
  )
}

export function HourglassIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 3.6h10M7 20.4h10" />
      <path d="M8.2 3.6c0 3.1 1.4 5.6 3.8 8.4-2.4 2.8-3.8 5.3-3.8 8.4M15.8 3.6c0 3.1-1.4 5.6-3.8 8.4 2.4 2.8 3.8 5.3 3.8 8.4" />
      <path d="M9.6 18.1h4.8" />
    </Svg>
  )
}

export function NotebookIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="5.4" y="3.6" width="13.2" height="16.8" rx="2.2" />
      <path d="M8.6 3.6v16.8" />
      <path d="M11.4 8h4.2M11.4 11.5h4.2M11.4 15h2.6" />
    </Svg>
  )
}

export function FlameIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 21c3.4 0 6-2.4 6-5.7 0-2.4-1.4-4.4-3.2-6.3-.5 1.3-1.2 2.2-2.2 2.8.2-2.8-.8-5.2-2.8-7.3-.2 2.8-1.4 4.9-3 6.7C5.5 12.6 5 14 5 15.4 5 18.7 7.6 21 12 21Z" />
      <path d="M12 21c-1.8 0-3.1-1.3-3.1-3 0-1.6 1-2.7 2.1-3.8.2 1 .6 1.7 1.2 2.2.4-1.3.9-2.3 1.7-3.2.8 1.2 1.3 2.6 1.3 4.2 0 2-1.4 3.6-3.2 3.6Z" />
    </Svg>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5 12.5l4.2 4.2L19 7.2" />
    </Svg>
  )
}

export function HeartIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 20.4s-7.2-4.3-7.2-9.4A4.2 4.2 0 0 1 12 8a4.2 4.2 0 0 1 7.2 3c0 5.1-7.2 9.4-7.2 9.4Z" />
    </Svg>
  )
}

export function LockIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="5" y="10" width="14" height="10" rx="2.4" />
      <path d="M8.4 10V7.6a3.6 3.6 0 0 1 7.2 0V10" />
      <circle cx="12" cy="15" r="1.2" />
    </Svg>
  )
}

export function DownloadIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 4v11M7.8 11.2 12 15.4l4.2-4.2M5 19.5h14" />
    </Svg>
  )
}

export function UploadIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 15.4V4.4M7.8 8.6 12 4.4l4.2 4.2M5 19.5h14" />
    </Svg>
  )
}

export function PhotoIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.6" y="5" width="16.8" height="14" rx="2.6" />
      <circle cx="8.6" cy="9.6" r="1.4" />
      <path d="M4.4 16.4 9 12l3.2 2.9 2.6-2.3 4.8 4.2" />
    </Svg>
  )
}

export function ClockIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 7.4V12l3 1.9" />
    </Svg>
  )
}

export function PlayIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8.4 5.6 18 12l-9.6 6.4V5.6Z" />
    </Svg>
  )
}

export function PauseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9 5.6v12.8M15 5.6v12.8" />
    </Svg>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5.5v13M5.5 12h13" />
    </Svg>
  )
}

export function MinusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5.5 12h13" />
    </Svg>
  )
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />
    </Svg>
  )
}

export function FileTextIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 3.5h6.8L18.5 8v12.5h-11V3.5Z" />
      <path d="M13.4 3.7V8.4h4.7M9.5 12h6M9.5 15.2h6" />
    </Svg>
  )
}

export function BracesIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.2 4.2c-2.1 0-2.7 1-2.7 3v1.1c0 1.4-.6 2.2-1.9 2.6 1.3.4 1.9 1.2 1.9 2.6v1.1c0 2 .6 3 2.7 3" />
      <path d="M14.8 4.2c2.1 0 2.7 1 2.7 3v1.1c0 1.4.6 2.2 1.9 2.6-1.3.4-1.9 1.2-1.9 2.6v1.1c0 2-.6 3-2.7 3" />
    </Svg>
  )
}

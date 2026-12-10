import { useId } from 'react';

export function NebulaLoomLogo({
  size = 32,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      fill="none"
      className={`shrink-0 ${className}`}
      aria-label="NebulaLoom"
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="36" y1="24" x2="476" y2="488" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E1B4B" />
          <stop offset="52%" stopColor="#4338CA" />
          <stop offset="100%" stopColor="#6D28D9" />
        </linearGradient>
        <radialGradient id={`${uid}-glow`} cx="50%" cy="44%" r="54%">
          <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.34" />
          <stop offset="60%" stopColor="#6366F1" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#1E1B4B" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${uid}-a`} x1="120" y1="120" x2="392" y2="392" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#E0F2FE" />
          <stop offset="100%" stopColor="#38BDF8" />
        </linearGradient>
        <linearGradient id={`${uid}-b`} x1="392" y1="120" x2="120" y2="392" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#E0E7FF" />
          <stop offset="100%" stopColor="#A78BFA" />
        </linearGradient>
        <clipPath id={`${uid}-tb`}>
          <rect x="190" y="100" width="132" height="120" />
          <rect x="190" y="292" width="132" height="120" />
        </clipPath>
        <clipPath id={`${uid}-lr`}>
          <rect x="100" y="190" width="120" height="132" />
          <rect x="292" y="190" width="120" height="132" />
        </clipPath>
      </defs>
      <rect x="12" y="12" width="488" height="488" rx="116" fill={`url(#${uid}-bg)`} />
      <rect x="12" y="12" width="488" height="488" rx="116" fill={`url(#${uid}-glow)`} />
      <rect x="16" y="16" width="480" height="480" rx="112" stroke="#FFFFFF" strokeOpacity="0.16" strokeWidth="8" />
      <g transform="translate(256 256) rotate(-45)">
        <rect x="-136" y="-60" width="272" height="120" rx="40" stroke={`url(#${uid}-b)`} strokeWidth="36" />
      </g>
      <g transform="translate(256 256) rotate(45)">
        <rect x="-136" y="-60" width="272" height="120" rx="40" stroke={`url(#${uid}-a)`} strokeWidth="36" />
      </g>
      <g clipPath={`url(#${uid}-tb)`}>
        <g transform="translate(256 256) rotate(45)">
          <rect x="-136" y="-60" width="272" height="120" rx="40" stroke="#251F66" strokeWidth="52" />
          <rect x="-136" y="-60" width="272" height="120" rx="40" stroke={`url(#${uid}-a)`} strokeWidth="36" />
        </g>
      </g>
      <g clipPath={`url(#${uid}-lr)`}>
        <g transform="translate(256 256) rotate(-45)">
          <rect x="-136" y="-60" width="272" height="120" rx="40" stroke="#251F66" strokeWidth="52" />
          <rect x="-136" y="-60" width="272" height="120" rx="40" stroke={`url(#${uid}-b)`} strokeWidth="36" />
        </g>
      </g>
      <circle cx="256" cy="256" r="15" fill="#7DD3FC" fillOpacity="0.92" />
    </svg>
  );
}

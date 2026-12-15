/**
 * Inline SVG stand-ins for before/after evidence photos. No external image URLs anywhere.
 * The "after" variant draws the damage and a red circle around it.
 */
export function EvidenceImage({ room, variant, title }: { room: string; variant: 'before' | 'after'; title: string }) {
  const isAfter = variant === 'after';
  return (
    <svg viewBox="0 0 320 200" role="img" aria-label={title}>
      <rect width="320" height="200" fill="var(--ill-bg)" />
      {/* back wall + floor */}
      <rect x="0" y="0" width="320" height="128" fill="var(--ill-wall)" />
      <polygon points="0,128 320,128 320,200 0,200" fill="var(--ill-floor)" />
      {/* window */}
      <rect x="208" y="22" width="78" height="58" rx="3" fill="var(--ill-window)" stroke="var(--ill-frame)" strokeWidth="3" />
      <line x1="247" y1="22" x2="247" y2="80" stroke="var(--ill-frame)" strokeWidth="3" />
      {/* sofa */}
      <rect x="26" y="78" width="140" height="44" rx="10" fill="var(--ill-sofa)" />
      <rect x="26" y="66" width="140" height="22" rx="10" fill="var(--ill-sofa-top)" />
      {/* coffee table (glass top) */}
      <rect x="92" y="138" width="150" height="16" rx="4" fill="var(--ill-glass)" stroke="var(--ill-glass-edge)" strokeWidth="2" opacity="0.9" />
      <rect x="104" y="154" width="8" height="26" fill="var(--ill-leg)" />
      <rect x="222" y="154" width="8" height="26" fill="var(--ill-leg)" />
      {isAfter ? (
        <g>
          <polyline points="128,140 146,147 158,141 176,150 190,143" fill="none" stroke="var(--ill-crack)" strokeWidth="2" />
          <polyline points="158,141 162,152" fill="none" stroke="var(--ill-crack)" strokeWidth="1.5" />
          <circle cx="160" cy="146" r="34" fill="none" stroke="var(--ill-mark)" strokeWidth="4" />
        </g>
      ) : null}
      <rect x="0" y="176" width="320" height="24" fill="var(--ill-bar)" />
      <text x="10" y="192" fill="var(--on-brand)" fontSize="12" fontFamily="var(--font)">
        {`${room} · ${isAfter ? 'after stay' : 'baseline'}`}
      </text>
    </svg>
  );
}

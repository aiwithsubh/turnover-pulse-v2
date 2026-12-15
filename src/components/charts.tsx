import type { CoveragePoint } from '../lib/analytics';
import type { ScorePart } from '../lib/score';

export function Sparkline({ values, label }: { values: (number | null)[]; label: string }) {
  const w = 120;
  const h = 32;
  const pts = values.map((v, i) => ({ v, x: values.length > 1 ? (i / (values.length - 1)) * (w - 4) + 2 : w / 2 }));
  const real = pts.filter((p): p is { v: number; x: number } => p.v !== null);
  if (real.length === 0) {
    return (
      <span className="muted" style={{ fontSize: 12 }}>
        No data yet
      </span>
    );
  }
  // Scale to the data, but never zoom in tighter than a 12-point range so noise doesn't look dramatic.
  const lo = Math.min(...real.map((p) => p.v));
  const hi = Math.max(...real.map((p) => p.v));
  const mid = (lo + hi) / 2;
  const half = Math.max(6, (hi - lo) / 2);
  const min = mid - half;
  const max = mid + half;
  const y = (v: number) => h - 3 - ((v - min) / Math.max(1, max - min)) * (h - 6);
  const d = real.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const first = real[0] as { v: number };
  const last = real[real.length - 1] as { v: number; x: number };
  const trendWord = last.v < first.v - 1 ? 'falling' : last.v > first.v + 1 ? 'rising' : 'flat';
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${label}: 14-day trend ${trendWord}, from ${first.v.toFixed(0)} to ${last.v.toFixed(0)}`}>
      <path d={d} fill="none" stroke="var(--chart-main)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last.x} cy={y(last.v)} r="3" fill="var(--chart-main)" />
    </svg>
  );
}

export function ScoreBars({ parts }: { parts: ScorePart[] }) {
  return (
    <div className="bars">
      {parts.map((p) => (
        <div className="bar-row" key={p.key}>
          <div className="bar-label">
            {p.label} <span className="muted">· {p.weight}%</span>
            <small>{p.detail}</small>
          </div>
          <div
            className="bar-track"
            role="meter"
            aria-label={p.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(p.value * 100)}
            aria-valuetext={`${Math.round(p.value * 100)}%`}
          >
            <div className="bar-fill" style={{ width: `${(p.value * 100).toFixed(1)}%` }} />
          </div>
          <div className="bar-pts">
            {p.points.toFixed(1)}
            <span className="muted">/{p.weight}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Daily coverage bars with the 70% alert threshold drawn as a dashed line. */
export function CoverageChart({ points, threshold = 0.7 }: { points: CoveragePoint[]; threshold?: number }) {
  const w = 560;
  const h = 180;
  const padL = 34;
  const padB = 22;
  const innerW = w - padL - 6;
  const innerH = h - padB - 8;
  const bw = innerW / Math.max(1, points.length);
  const yOf = (v: number) => 8 + innerH - v * innerH;
  const withData = points.filter((p) => p.coverage !== null);
  if (withData.length === 0) {
    return <p className="muted">No turnovers recorded yet.</p>;
  }
  const avg = withData.reduce((s, p) => s + (p.coverage ?? 0), 0) / withData.length;
  return (
    <figure style={{ margin: 0 }}>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        width="100%"
        role="img"
        aria-label={`Daily inspection coverage for the last ${points.length} days. Average ${Math.round(avg * 100)}%. Dashed line marks the ${Math.round(threshold * 100)}% alert threshold.`}
      >
        {[0, 0.5, 1].map((g) => (
          <g key={g}>
            <line x1={padL} x2={w - 4} y1={yOf(g)} y2={yOf(g)} stroke="var(--chart-grid)" />
            <text x={padL - 6} y={yOf(g) + 4} textAnchor="end" fontSize="10" fill="var(--text-meta)" fontFamily="var(--font)">
              {Math.round(g * 100)}%
            </text>
          </g>
        ))}
        {points.map((p, i) => {
          if (p.coverage === null) return null;
          const below = p.coverage < threshold;
          const barH = Math.max(1, p.coverage * innerH);
          return (
            <rect
              key={p.dayAgo}
              x={padL + i * bw + 1.5}
              y={8 + innerH - barH}
              width={Math.max(1, bw - 3)}
              height={barH}
              rx="2"
              fill={below ? 'var(--danger)' : 'var(--chart-main)'}
              opacity={below ? 0.9 : 0.8}
            >
              <title>{`${p.date}: ${Math.round(p.coverage * 100)}% (${p.inspections}/${p.turnovers})`}</title>
            </rect>
          );
        })}
        <line x1={padL} x2={w - 4} y1={yOf(threshold)} y2={yOf(threshold)} stroke="var(--text-secondary)" strokeDasharray="4 4" />
        {[0, Math.floor(points.length / 2), points.length - 1].map((i) => {
          const p = points[i];
          if (!p) return null;
          return (
            <text key={i} x={padL + i * bw + bw / 2} y={h - 6} textAnchor="middle" fontSize="10" fill="var(--text-meta)" fontFamily="var(--font)">
              {p.dayAgo === 0 ? 'Today' : p.date}
            </text>
          );
        })}
      </svg>
      <figcaption className="card-sub">
        Bars below the dashed {Math.round(threshold * 100)}% line are shown in red. Hover a bar for that day’s numbers.
      </figcaption>
    </figure>
  );
}

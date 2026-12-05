import { useId, useState } from 'react';
import type { RevenueSplit } from '../types';
import { fmtMoney, fmtMoneyShort } from '../format';
import { cx } from './ui';

// Categorical slots 1 and 2 of the validated chart palette (colour-blind safe as a pair).
export const REVENUE_COLORS = { insurance: '#257de0', retail: '#f47230' } as const;
const TRACK = '#e2e8f0';

type Part = 'insurance' | 'retail';
const LABELS: Record<Part, string> = { insurance: 'Insurance', retail: 'Retail' };

function arc(cx0: number, cy0: number, r: number, start: number, end: number) {
  const p = (a: number) => [cx0 + r * Math.sin(a), cy0 - r * Math.cos(a)];
  const [x1, y1] = p(start);
  const [x2, y2] = p(end);
  return `M ${x1} ${y1} A ${r} ${r} 0 ${end - start > Math.PI ? 1 : 0} 1 ${x2} ${y2}`;
}

/**
 * Ring split into insurance (blue) and retail (orange) with the total in the middle.
 * The legend below lists each part's amount and share, so nothing depends on colour alone.
 */
export function RevenueWheel({ title, data, size = 200, testId }: { title: string; data: RevenueSplit; size?: number; testId?: string }) {
  const [hover, setHover] = useState<Part | null>(null);
  const titleId = useId();
  const stroke = Math.max(14, Math.round(size * 0.11));
  const r = (size - stroke) / 2 - 2;
  const c = size / 2;
  const total = data.totalCents;
  const parts: { key: Part; cents: number }[] = [
    { key: 'insurance', cents: data.insuranceCents },
    { key: 'retail', cents: data.retailCents },
  ];
  // A 2px surface-coloured gap between segments, measured at the ring's outer edge.
  const gap = 2 / (r + stroke / 2);
  const present = parts.filter((p) => p.cents > 0);
  let angle = 0;
  const segments = present.map((p) => {
    const sweep = (p.cents / total) * Math.PI * 2;
    const start = angle;
    angle += sweep;
    if (present.length === 1) return { ...p, d: null as string | null };
    return { ...p, d: arc(c, c, r, start + gap / 2, start + sweep - gap / 2) };
  });
  const share = (cents: number) => (total ? Math.round((cents / total) * 100) : 0);
  const shown = hover ? parts.find((p) => p.key === hover)! : null;
  const summary = `${title}: ${fmtMoney(total)} total, insurance ${fmtMoney(data.insuranceCents)}, retail ${fmtMoney(data.retailCents)}`;

  return (
    <figure className="flex flex-col items-center gap-3" data-testid={testId} aria-labelledby={titleId}>
      <figcaption id={titleId} className="text-sm font-semibold text-slate-800">
        {title}
      </figcaption>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={summary} className="overflow-visible">
        {/* Empty track only when there is nothing to show, so the gaps between parts stay white. */}
        {total === 0 && <circle cx={c} cy={c} r={r} fill="none" stroke={TRACK} strokeWidth={stroke} data-testid="wheel-empty" />}
        {segments.map((s) =>
          s.d === null ? (
            <circle
              key={s.key}
              cx={c}
              cy={c}
              r={r}
              fill="none"
              stroke={REVENUE_COLORS[s.key]}
              strokeWidth={stroke}
              data-part={s.key}
              onPointerEnter={() => setHover(s.key)}
              onPointerLeave={() => setHover(null)}
            >
              <title>{`${LABELS[s.key]}: ${fmtMoney(s.cents)} (100%)`}</title>
            </circle>
          ) : (
            <path
              key={s.key}
              d={s.d}
              fill="none"
              stroke={REVENUE_COLORS[s.key]}
              strokeWidth={hover === s.key ? stroke + 4 : stroke}
              data-part={s.key}
              className="cursor-default transition-[stroke-width]"
              onPointerEnter={() => setHover(s.key)}
              onPointerLeave={() => setHover(null)}
            >
              <title>{`${LABELS[s.key]}: ${fmtMoney(s.cents)} (${share(s.cents)}%)`}</title>
            </path>
          ),
        )}
        <text x={c} y={c - size * 0.05} textAnchor="middle" className="fill-slate-500" style={{ fontSize: Math.max(11, size * 0.065) }}>
          {shown ? LABELS[shown.key] : 'Total'}
        </text>
        <text
          x={c}
          y={c + size * 0.09}
          textAnchor="middle"
          data-testid="wheel-total"
          className="fill-slate-900 font-semibold"
          style={{ fontSize: Math.max(16, size * (total >= 100_000_000 ? 0.12 : 0.14)) }}
        >
          {/* Full dollars when they fit; compact ($1.2M) on small wheels. */}
          {(size >= 180 ? fmtMoney : fmtMoneyShort)(Math.round((shown ? shown.cents : total) / 100) * 100)}
        </text>
      </svg>
      <ul className="w-full max-w-[16rem] text-sm" aria-label={`${title} breakdown`}>
        {parts.map((p) => (
          <li
            key={p.key}
            className={cx('flex items-center gap-2 rounded px-1.5 py-0.5', hover === p.key && 'bg-slate-100')}
            onPointerEnter={() => setHover(p.key)}
            onPointerLeave={() => setHover(null)}
            data-testid={`legend-${p.key}`}
          >
            <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: REVENUE_COLORS[p.key] }} />
            <span className="text-slate-700">{LABELS[p.key]}</span>
            <span className="ml-auto font-medium text-slate-900">{fmtMoney(p.cents)}</span>
            <span className="w-10 text-right text-xs text-slate-500">{share(p.cents)}%</span>
          </li>
        ))}
        <li className="mt-1 flex justify-between border-t border-slate-200 px-1.5 pt-1 text-xs text-slate-500">
          <span>
            {data.jobs} paid job{data.jobs === 1 ? '' : 's'}
          </span>
          <span>{fmtMoney(total)}</span>
        </li>
      </ul>
    </figure>
  );
}

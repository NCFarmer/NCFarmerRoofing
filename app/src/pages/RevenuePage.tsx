import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api';
import type { Revenue } from '../types';
import { useSession } from '../session';
import { RevenueWheel } from '../components/RevenueWheel';
import { ErrorBox, Segmented, Spinner, cx, inputNarrow } from '../components/ui';
import { useUpdateParams } from '../useUpdateParams';

export function RevenuePage() {
  const { user } = useSession();
  const [params] = useSearchParams();
  const thisYear = new Date().getFullYear();
  const thisQuarter = Math.floor(new Date().getMonth() / 3) + 1;
  const period = (['ytd', 'quarter', 'all'] as const).find((p) => p === params.get('period')) ?? 'ytd';
  const year = Number(params.get('year')) || thisYear;
  const quarter = Number(params.get('quarter')) || (year === thisYear ? thisQuarter : 4);
  const query = period === 'all' ? { period: 'all' } : period === 'quarter' ? { period: 'quarter', year, quarter } : { period: 'year', year };
  const q = useQuery({ queryKey: ['revenue', query], queryFn: () => api.get<Revenue>(`/api/revenue${qs(query)}`) });
  const years = Array.from({ length: 6 }, (_, i) => thisYear - i);
  const setParam = useUpdateParams();
  // "Company YTD", "Company Q2 2026", "Company all time"...
  const label =
    period === 'all' ? 'all time' : period === 'quarter' ? `Q${quarter} ${year}` : year === thisYear ? 'YTD' : String(year);
  const range =
    period === 'all'
      ? 'every year'
      : period === 'quarter'
        ? `${['Jan 1 – Mar 31', 'Apr 1 – Jun 30', 'Jul 1 – Sep 30', 'Oct 1 – Dec 31'][quarter - 1]} ${year}`
        : year === thisYear
          ? `Jan 1 – today, ${year}`
          : `Jan 1 – Dec 31 ${year}`;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Revenue</h1>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Period">
          <Segmented
            label="Show"
            value={period}
            onChange={(v) => setParam({ period: v === 'ytd' ? null : v })}
            options={[
              { value: 'ytd', label: 'Year to date' },
              { value: 'quarter', label: 'Quarterly' },
              { value: 'all', label: 'All time' },
            ]}
          />
          {period !== 'all' && (
            <select aria-label="Year" className={cx(inputNarrow, 'w-auto py-1.5')} value={year} onChange={(e) => setParam({ year: Number(e.target.value) === thisYear ? null : e.target.value, quarter: null })}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {period === 'ytd' && y !== thisYear ? `${y} (full year)` : y}
                </option>
              ))}
            </select>
          )}
          {period === 'quarter' && (
            <select aria-label="Quarter" className={cx(inputNarrow, 'w-auto py-1.5')} value={quarter} onChange={(e) => setParam({ quarter: e.target.value })}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n} disabled={year === thisYear && n > thisQuarter}>
                  Q{n}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <p className="text-sm text-slate-500">
        Total job value of jobs with a <strong>deposit date</strong> (set when a job reaches Job scheduled), counted on that date: <span data-testid="revenue-range">{range}</span>. Each job counts for the rep assigned to the homeowner.
      </p>

      {q.isLoading && <Spinner />}
      {q.error && <ErrorBox error={q.error} />}
      {q.data && (
        <>
          <p data-testid="quarter-leader" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <span aria-hidden>🏆 </span>
            <span className="font-semibold">Leading this quarter:</span>{' '}
            {q.data.leaders.length ? <strong>{q.data.leaders.join(' and ')}</strong> : 'nobody yet'} <span className="text-amber-800">({q.data.leadingQuarter})</span>
          </p>
          {q.data.missingValue > 0 && (
            <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              {q.data.missingValue} sold job{q.data.missingValue === 1 ? ' has' : 's have'} no total job value entered, so {q.data.missingValue === 1 ? "it isn't" : "they aren't"} in these
              totals. Add the value on the job page.
            </p>
          )}
          {q.data.company && (
            <section className="flex justify-center rounded-2xl border border-slate-200 bg-white p-4" aria-label="Company revenue">
              <RevenueWheel title={`Company ${label}`} data={q.data.company} size={240} testId="wheel-company" />
            </section>
          )}
          <section aria-label="Revenue by rep">
            {q.data.company && <h2 className="mb-2 text-base font-semibold">By rep</h2>}
            <ul className={cx('grid gap-3', q.data.company ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1')}>
              {q.data.reps.map((r) => (
                <li key={r.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <RevenueWheel
                    title={`${r.name}${r.id === user.id ? ' (you)' : ''}${r.active ? '' : ' (inactive)'}`}
                    data={r}
                    size={q.data!.company ? 180 : 240}
                    testId={`wheel-rep-${r.id}`}
                  />
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

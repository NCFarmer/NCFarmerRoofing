import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { fmtDateTime, fmtSize } from '../format';
import { Button, Spinner, inputClass, useToast } from './ui';
import { DownloadLink } from './DownloadLink';

type ReportList = {
  current: { period: string; label: string; range: string };
  reports: { id: number; period: string; label: string; range: string; size: number; madeAt: string }[];
  missing: { period: string; label: string }[];
};

const linkBtn = 'inline-flex items-center rounded-lg px-2.5 py-1.5 text-sm font-medium';

/** Settings → Quarterly reports: an Excel file per quarter, made by itself when the quarter ends. */
export function ReportsSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['reports'], queryFn: () => api.get<ReportList>('/api/reports') });
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const make = async (period: string, again: boolean) => {
    setBusy(period);
    try {
      const r = await api.post<{ label: string }>('/api/reports', { period });
      await qc.invalidateQueries({ queryKey: ['reports'] });
      setPick('');
      toast(again ? `${r.label} report made again with today's data` : `${r.label} report made`);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const d = q.data;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Quarterly reports">
      <h2 className="mb-1 text-base font-semibold">Quarterly reports</h2>
      <p className="mb-3 text-sm text-slate-500">
        An Excel file for each quarter: a summary with charts (leads, jobs sold, value, builds, close rate, by rep, lead source and crew), plus every contact, job, build and problem. It&apos;s made by itself when a
        quarter ends and kept here. Opens in Excel, Numbers or Google Sheets, on a phone too.
      </p>
      {q.isLoading && <Spinner />}
      {d && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm">
            <span className="font-semibold">{d.current.label}</span>
            <span className="text-slate-500">{d.current.range} (in progress)</span>
            <DownloadLink href="/api/reports/current.xlsx" className={`${linkBtn} ml-auto bg-brand-800 text-white hover:bg-brand-900`}>
              Download this quarter so far
            </DownloadLink>
          </div>
          {d.reports.length === 0 ? (
            <p className="text-sm text-slate-500">No finished quarters yet. The {d.current.label} report will appear here when the quarter ends.</p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200" aria-label="Past quarters">
              {d.reports.map((r) => (
                <li key={r.id} data-testid="report-row" className="flex flex-wrap items-center gap-2 p-3 text-sm">
                  <span className="font-semibold">{r.label}</span>
                  <span className="text-slate-500">{r.range}</span>
                  <span className="text-xs text-slate-400">
                    made {fmtDateTime(r.madeAt)} · {fmtSize(r.size)}
                  </span>
                  <div className="ml-auto flex gap-2">
                    <DownloadLink href={`/api/reports/${r.id}/file`} className={`${linkBtn} border border-slate-300 hover:bg-slate-50`}>
                      Download
                    </DownloadLink>
                    <Button small variant="ghost" disabled={busy === r.period} onClick={() => void make(r.period, true)}>
                      Make again
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {d.missing.length > 0 && (
            <div className="flex flex-wrap items-end gap-2 text-sm">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-slate-700">Make a report for an earlier quarter</span>
                <select className={inputClass} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Earlier quarter">
                  <option value="">Pick a quarter…</option>
                  {d.missing.map((m) => (
                    <option key={m.period} value={m.period}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <Button disabled={!pick || busy !== null} onClick={() => void make(pick, false)}>
                Make report
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

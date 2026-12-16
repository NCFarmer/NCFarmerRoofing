import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { copyText } from '../share';
import { Badge, Button, ConfirmDialog, Spinner, useToast } from './ui';

type SheetStatus = { on: boolean; contactInfo: boolean; links: { sheet: string; url: string }[] };

const LABELS: Record<string, { name: string; what: string }> = {
  contacts: { name: 'Contacts', what: 'every homeowner, rep, lead source and address' },
  jobs: { name: 'Jobs', what: 'every job: stage, value, insurance, deposit and paid dates, crew' },
  builds: { name: 'Builds', what: 'scheduled and finished builds: build date, completed on, crew, problems' },
  monthly: { name: 'Monthly', what: 'one row per month: leads, jobs sold, value sold, builds, deposits, problems (ready to chart)' },
  stages: { name: 'Stages', what: 'how many jobs (and how much value) are in each stage right now' },
};

/** Settings → Live spreadsheet: private links Google Sheets or Excel pull in and refresh by themselves. */
export function SheetsSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['sheet-settings'], queryFn: () => api.get<SheetStatus>('/api/settings/sheets') });
  const [confirm, setConfirm] = useState<'new' | 'off' | null>(null);
  const [busy, setBusy] = useState(false);
  const s = q.data;

  const run = async (fn: () => Promise<SheetStatus>, msg: string) => {
    setBusy(true);
    try {
      qc.setQueryData(['sheet-settings'], await fn());
      setConfirm(null);
      toast(msg);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const copy = async (text: string, what: string) => {
    if (await copyText(text)) toast(`${what} copied`);
    else window.prompt('Copy this:', text);
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Live spreadsheet">
      <h2 className="mb-1 text-base font-semibold">Live spreadsheet</h2>
      <p className="mb-3 text-sm text-slate-500">
        Private links to your contacts, jobs and builds for Google Sheets or Excel. The sheet refreshes itself (Google Sheets about every hour), so charts you make there stay up to date.
      </p>
      {q.isLoading && <Spinner />}
      {s && !s.on && (
        <Button variant="primary" disabled={busy} onClick={() => void run(() => api.post('/api/settings/sheets/new-link'), 'Spreadsheet links are on')}>
          Turn on spreadsheet links
        </Button>
      )}
      {s?.on && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="green">On</Badge>
            <span className="text-sm text-slate-600">Anyone with these links can see the data. Only share the spreadsheet with people you trust.</span>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={s.contactInfo}
              onChange={(e) => {
                // Ticks at once; the server's answer follows.
                qc.setQueryData(['sheet-settings'], { ...s, contactInfo: e.target.checked });
                void run(() => api.put('/api/settings/sheets', { contactInfo: e.target.checked }), e.target.checked ? 'Phone numbers and emails are now included' : 'Phone numbers and emails are now left out');
              }}
            />
            <span>Include homeowner phone numbers and emails (Contacts tab)</span>
          </label>
          <ul className="flex flex-col divide-y divide-slate-100 rounded-xl border border-slate-200" aria-label="Spreadsheet links">
            {s.links.map((l) => (
              <li key={l.sheet} data-testid="sheet-link" className="flex flex-col gap-1.5 p-3 text-sm">
                <div>
                  <span className="font-semibold">{LABELS[l.sheet]?.name ?? l.sheet}</span>
                  <span className="text-slate-500">: {LABELS[l.sheet]?.what}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button small variant="primary" onClick={() => void copy(`=IMPORTDATA("${l.url}")`, 'Google Sheets formula')}>
                    Copy for Google Sheets
                  </Button>
                  <Button small onClick={() => void copy(l.url, 'Link')}>
                    Copy link (Excel)
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <details className="text-sm text-slate-600">
            <summary className="cursor-pointer font-medium text-slate-800">How to set it up</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>In Google Sheets, make a new spreadsheet and add a tab for each link (Contacts, Jobs, Builds, Monthly, Stages).</li>
              <li>Tap <strong>Copy for Google Sheets</strong>, click cell A1 of that tab, and paste. The data appears in a few seconds.</li>
              <li>
                For graphs, make another tab and use Insert → Chart on the Monthly or Stages data, or a pivot table on Jobs. Don&apos;t type into the imported tabs; they&apos;re replaced on every refresh.
              </li>
              <li>Share the spreadsheet (Share button) with the people who should see it.</li>
              <li>Excel: Data → From Web, paste the link. Refresh with Data → Refresh All (or set it to refresh every hour).</li>
            </ol>
          </details>
          <div className="flex flex-wrap gap-2">
            <Button small onClick={() => setConfirm('new')}>
              Make new links
            </Button>
            <Button small variant="ghost" className="text-red-700" onClick={() => setConfirm('off')}>
              Turn off
            </Button>
          </div>
        </div>
      )}
      {confirm === 'new' && (
        <ConfirmDialog
          title="Make new spreadsheet links?"
          message="The current links stop working right away (use this if a link got out). Paste the new ones into your spreadsheet."
          confirmLabel="Make new links"
          tone="primary"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void run(() => api.post('/api/settings/sheets/new-link'), 'New links made. Paste them into your spreadsheet.')}
        />
      )}
      {confirm === 'off' && (
        <ConfirmDialog
          title="Turn off spreadsheet links?"
          message="The links stop working and the spreadsheet stops updating. It keeps the last data it had until it next refreshes."
          confirmLabel="Turn off"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void run(() => api.del('/api/settings/sheets'), 'Spreadsheet links turned off')}
        />
      )}
    </section>
  );
}

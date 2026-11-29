import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { DuplicateMatch } from '../types';
import { Badge, Button, cx, inputClass } from '../components/ui';

const FIELDS: { key: string; label: string }[] = [
  { key: 'fullName', label: 'Full name' },
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'houseNumber', label: 'House number' },
  { key: 'street', label: 'Street' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'zip', label: 'ZIP' },
  { key: 'fullAddress', label: 'Full address (one column)' },
  { key: 'owner', label: 'Owner (assigned rep)' },
  { key: 'leadSource', label: 'Lead source' },
  { key: 'stormTag', label: 'Storm tag' },
  { key: 'notes', label: 'Notes' },
];

interface Preview {
  headers: string[];
  preview: string[][];
  totalRows: number;
  mapping: Record<string, number>;
}
interface CheckRow {
  row: number;
  name: string;
  phone: string;
  address: string;
  error: string | null;
  warnings: string[];
  duplicates: DuplicateMatch[];
  valid: boolean;
}
interface Summary {
  imported: { row: number; contactId: number; name: string }[];
  skipped: { row: number; name: string; reason: string }[];
  failed: { row: number; name: string; reason: string }[];
  warnings: { row: number; message: string }[];
  total: number;
}

export function ImportPage() {
  const qc = useQueryClient();
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<CheckRow[] | null>(null);
  const [decisions, setDecisions] = useState<Record<number, 'skip' | 'import'>>({});
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const step = summary ? 4 : check ? 3 : preview ? 2 : 1;
  const mappingBody = () => Object.fromEntries(Object.entries(mapping).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));

  const run = async <T,>(fn: () => Promise<T>) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(errorText(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setFileName(file.name);
    setCsv(text);
    setCheck(null);
    setSummary(null);
    const p = await run(() => api.post<Preview>('/api/import/preview', { csv: text }));
    if (p) {
      setPreview(p);
      setMapping(Object.fromEntries(FIELDS.map((f) => [f.key, p.mapping[f.key] !== undefined ? String(p.mapping[f.key]) : ''])));
    }
  };

  const runCheck = async () => {
    const rows = await run(() => api.post<CheckRow[]>('/api/import/check', { csv, mapping: mappingBody() }));
    if (rows) {
      setCheck(rows);
      setDecisions(Object.fromEntries(rows.filter((r) => r.duplicates.length).map((r) => [r.row, 'skip' as const])));
    }
  };

  const commit = async () => {
    const s = await run(() => api.post<Summary>('/api/import/commit', { csv, mapping: mappingBody(), decisions }));
    if (s) {
      setSummary(s);
      await qc.invalidateQueries({ queryKey: ['contacts'] });
      await qc.invalidateQueries({ queryKey: ['jobs'] });
    }
  };

  const reset = () => {
    setCsv(null);
    setPreview(null);
    setCheck(null);
    setSummary(null);
    setFileName('');
  };

  const dupes = check?.filter((r) => r.valid && r.duplicates.length) ?? [];
  const bad = check?.filter((r) => !r.valid) ?? [];
  const clean = check?.filter((r) => r.valid && !r.duplicates.length) ?? [];

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div>
        <Link to="/settings" className="text-sm text-brand-800 underline">
          ← Settings
        </Link>
        <h1 className="mt-1 text-xl font-semibold">Import contacts (CSV)</h1>
        <ol className="mt-2 flex flex-wrap gap-2 text-xs" aria-label="Import steps">
          {['Choose file', 'Map columns', 'Review duplicates', 'Done'].map((s, i) => (
            <li key={s} aria-current={step === i + 1 ? 'step' : undefined} className={cx('rounded-full px-2.5 py-1', step === i + 1 ? 'bg-brand-800 text-white' : 'bg-slate-200 text-slate-600')}>
              {i + 1}. {s}
            </li>
          ))}
        </ol>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}

      {step === 1 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="mb-3 text-sm text-slate-600">In Pipedrive: Contacts → People → … → Export → CSV. Then choose that file here.</p>
          <label className="inline-flex cursor-pointer items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white">
            Choose CSV file
            <input type="file" accept=".csv,text/csv" data-testid="csv-input" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
          </label>
        </section>
      )}

      {step === 2 && preview && (
        <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-sm text-slate-600">
            <strong>{fileName}</strong>: {preview.totalRows} rows. Check which column feeds each field.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {FIELDS.map((f) => (
              <label key={f.key} className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{f.label}</span>
                <select aria-label={`Column for ${f.label}`} className={inputClass} value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}>
                  <option value="">— not imported —</option>
                  {preview.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <h2 className="text-sm font-semibold">First {Math.min(10, preview.preview.length)} rows</h2>
          <div className="max-w-full overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full text-left text-xs" data-testid="import-preview">
              <thead className="bg-slate-50">
                <tr>
                  {FIELDS.filter((f) => mapping[f.key]).map((f) => (
                    <th key={f.key} className="whitespace-nowrap px-2 py-1.5 font-semibold">
                      {f.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.preview.map((r, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    {FIELDS.filter((f) => mapping[f.key]).map((f) => (
                      <td key={f.key} className="whitespace-nowrap px-2 py-1.5">
                        {r[Number(mapping[f.key])] ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={reset}>Start over</Button>
            <Button variant="primary" disabled={busy} onClick={() => void runCheck()}>
              Next: check for duplicates
            </Button>
          </div>
        </section>
      )}

      {step === 3 && check && (
        <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
          <p className="text-sm" data-testid="check-summary">
            {clean.length} ready · {dupes.length} possible duplicate{dupes.length === 1 ? '' : 's'} · {bad.length} with problems
          </p>
          {dupes.length > 0 && (
            <div>
              <h2 className="mb-2 text-sm font-semibold">Possible duplicates: choose for each</h2>
              <ul className="flex flex-col gap-2">
                {dupes.map((r) => (
                  <li key={r.row} data-testid="dupe-row" className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-sm sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">
                        Row {r.row}: {r.name} · {r.phone}
                      </div>
                      <div className="text-xs text-slate-600">{r.address}</div>
                      {r.duplicates.map((d, i) => (
                        <div key={i} className="text-xs text-amber-900">
                          Matches {d.inFileRow ? `row ${d.inFileRow} in this file` : 'existing contact'} {d.name} (same {d.reasons.join(' and ')})
                        </div>
                      ))}
                    </div>
                    <div role="radiogroup" aria-label={`Row ${r.row} decision`} className="flex gap-3">
                      {(['skip', 'import'] as const).map((d) => (
                        <label key={d} className="flex items-center gap-1.5">
                          <input type="radio" name={`dec-${r.row}`} checked={decisions[r.row] === d} onChange={() => setDecisions({ ...decisions, [r.row]: d })} />
                          {d === 'skip' ? 'Skip' : 'Import anyway'}
                        </label>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {bad.length > 0 && (
            <div>
              <h2 className="mb-2 text-sm font-semibold">Rows that can't be imported</h2>
              <ul className="flex flex-col gap-1 text-sm">
                {bad.map((r) => (
                  <li key={r.row} className="rounded bg-red-50 px-2 py-1 text-red-800">
                    Row {r.row}
                    {r.name ? ` (${r.name})` : ''}: {r.error}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setCheck(null)}>Back to mapping</Button>
            <Button variant="primary" disabled={busy} onClick={() => void commit()}>
              Import
            </Button>
          </div>
        </section>
      )}

      {step === 4 && summary && (
        <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4" aria-label="Import result">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone="green">Imported: {summary.imported.length}</Badge>
            <Badge tone="amber">Skipped: {summary.skipped.length}</Badge>
            <Badge tone="red">Failed: {summary.failed.length}</Badge>
          </div>
          {summary.skipped.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold">Skipped</h2>
              <ul className="text-sm text-slate-700">
                {summary.skipped.map((s) => (
                  <li key={s.row}>
                    Row {s.row} ({s.name}): {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {summary.failed.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold">Failed</h2>
              <ul className="text-sm text-red-800" data-testid="failed-list">
                {summary.failed.map((s) => (
                  <li key={s.row}>
                    Row {s.row}
                    {s.name ? ` (${s.name})` : ''}: {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {summary.warnings.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold">Notes</h2>
              <ul className="text-sm text-slate-600">
                {summary.warnings.map((w, i) => (
                  <li key={i}>
                    Row {w.row}: {w.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={reset}>Import another file</Button>
            <Link to="/contacts" className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white">
              View contacts
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { JobDetail } from '../types';
import { fmtDate, fmtDateTime, fmtMoney } from '../format';
import { Badge, Button, ConfirmDialog, ErrorBox, Field, Modal, Spinner, inputClass, useToast } from '../components/ui';
import { PdfPreview } from '../components/DocPreview';
import { useSession } from '../session';
import { WorkOrderCard } from '../components/WorkOrderCard';
import { ESTIMATE_STATUS_LABELS, type EstimateItem, type EstimateStatus } from '../../../shared/estimates';

export interface Estimate {
  id: number;
  jobId: number;
  number: number;
  template: string;
  templateName: string;
  title: string;
  items: EstimateItem[];
  notes: string | null;
  color: string | null;
  repName: string | null;
  status: EstimateStatus;
  totalCents: number;
  createdAt: string;
  sentAt: string | null;
  sentTo: string | null;
  viewedAt: string | null;
  signedAt: string | null;
  signedName: string | null;
  signedDocumentId: number | null;
  signPath: string;
}
type Template = { key: string; name: string; coverTitle: string; colors: string[] };

const TONE: Record<EstimateStatus, 'slate' | 'amber' | 'green' | 'red'> = { draft: 'slate', sent: 'amber', signed: 'green', void: 'red' };
const useTemplates = () => useQuery({ queryKey: ['estimate-templates'], queryFn: () => api.get<Template[]>('/api/estimate-templates'), staleTime: Infinity });

export function EstimatesTab({ job }: { job: JobDetail }) {
  const navigate = useNavigate();
  const toast = useToast();
  const list = useQuery({ queryKey: ['estimates', job.id], queryFn: () => api.get<Estimate[]>(`/api/jobs/${job.id}/estimates`) });
  const templates = useTemplates();
  const [template, setTemplate] = useState('landmark');
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      const e = await api.post<Estimate>(`/api/jobs/${job.id}/estimates`, { template });
      navigate(`/jobs/${job.id}/estimates/${e.id}`);
    } catch (err) {
      toast(errorText(err), 'error');
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <WorkOrderCard job={job} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[14rem] flex-1">
          <Field label="New estimate from">
            {(id) => (
              <select id={id} className={inputClass} value={template} onChange={(e) => setTemplate(e.target.value)}>
                {templates.data?.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Button variant="primary" disabled={busy || !templates.data} onClick={() => void create()}>
          + New estimate
        </Button>
      </div>
      {list.isLoading && <Spinner />}
      {list.error && <ErrorBox error={list.error} />}
      {list.data?.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No estimates yet.</p>}
      <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Estimates">
        {list.data?.map((e) => (
          <li key={e.id}>
            <Link to={`/jobs/${job.id}/estimates/${e.id}`} data-testid="estimate-row" className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm hover:bg-slate-50">
              <span className="font-semibold">Estimate #{e.number}</span>
              <span className="text-slate-500">{e.templateName}</span>
              <Badge tone={TONE[e.status]}>{e.status === 'signed' ? `Signed ${fmtDate(e.signedAt)}` : ESTIMATE_STATUS_LABELS[e.status]}</Badge>
              {e.status === 'sent' && e.viewedAt && <Badge tone="blue">Opened</Badge>}
              <span className="ml-auto font-semibold">{fmtMoney(e.totalCents)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Row = { id: number; title: string; description: string; amount: string };
let rowId = 0;
const dollars = (c: number | null) => (c === null ? '' : (c / 100).toFixed(2).replace(/\.00$/, ''));
const toCents = (v: string) => {
  const n = Number(v.replace(/[$,\s]/g, ''));
  return v.trim() === '' || !Number.isFinite(n) ? null : Math.round(n * 100);
};

export function EstimatePage() {
  const { id, estimateId } = useParams();
  const jobId = Number(id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const job = useQuery({ queryKey: ['job', jobId], queryFn: () => api.get<JobDetail>(`/api/jobs/${jobId}`) });
  const est = useQuery({ queryKey: ['estimate', Number(estimateId)], queryFn: () => api.get<Estimate>(`/api/estimates/${estimateId}`) });
  const templates = useTemplates();

  const [title, setTitle] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [notes, setNotes] = useState('');
  const [color, setColor] = useState('');
  const [loaded, setLoaded] = useState<string | null>(null);
  const [savedJson, setSavedJson] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | 'send' | 'delete' | 'void'>(null);
  const [previewing, setPreviewing] = useState<number | null>(null);

  useEffect(() => {
    const d = est.data;
    // Reload the form when the estimate changes on the server (e.g. it was just signed).
    const key = d ? `${d.id}:${d.status}` : null;
    if (!d || loaded === key) return;
    setLoaded(key);
    setTitle(d.title);
    setRows(d.items.map((i) => ({ id: ++rowId, title: i.title, description: i.description, amount: dollars(i.amountCents) })));
    setNotes(d.notes ?? '');
    setColor(d.color ?? '');
    setSavedJson('');
  }, [est.data, loaded]);

  const body = useMemo(() => ({ title, items: rows.map((r) => ({ title: r.title, description: r.description, amount: r.amount })), notes, color }), [title, rows, notes, color]);
  useEffect(() => {
    if (loaded && savedJson === '') setSavedJson(JSON.stringify(body));
  }, [loaded, body, savedJson]);
  const dirty = !!loaded && savedJson !== '' && JSON.stringify(body) !== savedJson;
  const totalCents = rows.reduce((s, r) => s + (toCents(r.amount) ?? 0), 0);
  const update = (rid: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === rid ? { ...r, ...patch } : r)));

  const save = async (quiet = false) => {
    if (!dirty) return true;
    setBusy(true);
    setError(null);
    try {
      const saved = await api.put<Estimate>(`/api/estimates/${estimateId}`, body);
      qc.setQueryData(['estimate', saved.id], saved);
      void qc.invalidateQueries({ queryKey: ['estimates', jobId] });
      setSavedJson(JSON.stringify(body));
      if (!quiet) toast('Estimate saved');
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const refresh = (e: Estimate) => {
    qc.setQueryData(['estimate', e.id], e);
    void qc.invalidateQueries({ queryKey: ['estimates', jobId] });
    void qc.invalidateQueries({ queryKey: ['notes', jobId] });
  };

  if (job.isLoading || est.isLoading) return <Spinner />;
  if (job.error || !job.data) return <ErrorBox error={job.error} />;
  if (est.error || !est.data) return <ErrorBox error={est.error} />;
  const j = job.data;
  const e = est.data;
  const locked = e.status === 'signed' || e.status === 'void';
  const tpl = templates.data?.find((t) => t.key === e.template);

  const copyLink = async () => {
    if (!(await save(true))) return;
    try {
      const r = await api.post<Estimate & { url: string }>(`/api/estimates/${e.id}/link`);
      refresh(r);
      await navigator.clipboard.writeText(r.url).catch(() => undefined);
      toast('Signing link copied. Paste it into a text to the homeowner.');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div>
        <Link to={`/jobs/${jobId}?tab=estimates`} className="text-sm text-brand-800 hover:underline">
          ← Job #{jobId}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-auto text-xl font-semibold">Estimate #{e.number}</h1>
          <Badge tone={TONE[e.status]}>{ESTIMATE_STATUS_LABELS[e.status]}</Badge>
        </div>
        <p className="text-sm text-slate-600">
          {j.contact.firstName} {j.contact.lastName} · {j.property.address} · {e.templateName}
        </p>
        <p className="text-sm text-slate-500" data-testid="estimate-status">
          {e.status === 'signed'
            ? `Signed by ${e.signedName} on ${fmtDateTime(e.signedAt)}. The signed copy is in Files.`
            : e.status === 'sent'
              ? `Sent ${fmtDateTime(e.sentAt)}${e.sentTo ? ` to ${e.sentTo}` : ''}. ${e.viewedAt ? `Opened ${fmtDateTime(e.viewedAt)}.` : 'Not opened yet.'}`
              : e.status === 'void'
                ? 'Voided: its link no longer works.'
                : `Signed for the company by ${e.repName ?? 'the rep'} automatically.`}
        </p>
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4" aria-label="Estimate">
        <Field label="Cover title">{(fid) => <input id={fid} disabled={locked} className={inputClass} value={title} onChange={(ev) => setTitle(ev.target.value)} />}</Field>

        <ol className="flex flex-col gap-3" aria-label="Line items">
          {rows.map((r, i) => (
            <li key={r.id} data-testid="estimate-item" className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <Field label={`Item ${i + 1}`}>{(fid) => <input id={fid} disabled={locked} className={inputClass} value={r.title} onChange={(ev) => update(r.id, { title: ev.target.value })} />}</Field>
                </div>
                <div className="sm:w-40">
                  <Field label="Price ($)">
                    {(fid) => <input id={fid} disabled={locked} inputMode="decimal" placeholder="0.00" className={inputClass} value={r.amount} onChange={(ev) => update(r.id, { amount: ev.target.value })} />}
                  </Field>
                </div>
                {rows.length > 1 && !locked && (
                  <Button small variant="ghost" aria-label={`Remove item ${i + 1}`} className="self-end text-red-700" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>
                    Remove
                  </Button>
                )}
              </div>
              <Field label="Scope and details" hint="**bold**, a line starting with - is a bullet, *** TEXT *** is an underlined callout, a blank line starts a new paragraph.">
                {(fid) => <textarea id={fid} disabled={locked} rows={r.description.length > 400 ? 12 : 4} className={`${inputClass} font-mono text-xs`} value={r.description} onChange={(ev) => update(r.id, { description: ev.target.value })} />}
              </Field>
            </li>
          ))}
        </ol>
        {!locked && (
          <Button className="self-start" onClick={() => setRows((rs) => [...rs, { id: ++rowId, title: '', description: '', amount: '' }])}>
            + Add item
          </Button>
        )}

        <div className="ml-auto flex w-full max-w-sm items-baseline justify-between border-t border-slate-200 pt-3 text-base font-semibold">
          <span>Total</span>
          <span data-testid="estimate-total">{fmtMoney(totalCents)}</span>
        </div>

        {tpl && tpl.colors.length > 0 && (
          <div className="sm:w-80">
            <Field label="Color" hint="The homeowner can pick or change it when they sign.">
              {(fid) => (
                <select id={fid} disabled={locked} className={inputClass} value={color} onChange={(ev) => setColor(ev.target.value)}>
                  <option value="">Not chosen yet</option>
                  {tpl.colors.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        )}
        <Field label="Customer notes (optional, printed on the summary page)">
          {(fid) => <textarea id={fid} disabled={locked} rows={2} className={inputClass} value={notes} onChange={(ev) => setNotes(ev.target.value)} />}
        </Field>

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!locked && (
            <span className="mr-auto text-sm text-slate-500" data-testid="estimate-save-state">
              {dirty ? 'Unsaved changes' : 'Saved'}
            </span>
          )}
          {e.status !== 'signed' && (
            <Button small variant="ghost" className="text-red-700" onClick={() => setDialog('delete')}>
              Delete
            </Button>
          )}
          {e.status === 'sent' && (
            <Button small variant="ghost" className="text-red-700" onClick={() => setDialog('void')}>
              Void
            </Button>
          )}
          {!locked && (
            <Button disabled={busy || !dirty} onClick={() => void save()}>
              Save
            </Button>
          )}
          <Button
            onClick={async () => {
              if (await save(true)) setPreviewing(Date.now());
            }}
          >
            {e.status === 'signed' ? 'View signed copy' : 'Preview PDF'}
          </Button>
          {!locked && (
            <>
              <Button onClick={() => void copyLink()}>Copy signing link</Button>
              <Button
                variant="primary"
                onClick={async () => {
                  if (await save(true)) setDialog('send');
                }}
              >
                {e.status === 'sent' ? 'Send again' : 'Send to sign'}
              </Button>
            </>
          )}
        </div>
      </section>

      {dialog === 'send' && <SendDialog estimate={e} job={j} onClose={() => setDialog(null)} onSent={(x) => (setDialog(null), refresh(x))} />}
      {previewing && (
        <PdfPreview title={`Estimate #${e.number}`} url={`/api/estimates/${e.id}/pdf?v=${previewing}`} downloadUrl={`/api/estimates/${e.id}/pdf?download=1`} onClose={() => setPreviewing(null)} />
      )}
      {dialog === 'void' && (
        <ConfirmDialog
          title={`Void estimate #${e.number}?`}
          message="Its signing link stops working, so the homeowner can't sign it. Make a new estimate to send a different one."
          confirmLabel="Void estimate"
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            try {
              refresh(await api.post<Estimate>(`/api/estimates/${e.id}/void`));
              setDialog(null);
              toast(`Estimate #${e.number} voided`);
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={`Delete estimate #${e.number}?`}
          message="The estimate is removed and its signing link stops working."
          confirmLabel="Delete estimate"
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            try {
              await api.del(`/api/estimates/${e.id}`);
              await qc.invalidateQueries({ queryKey: ['estimates', jobId] });
              toast(`Estimate #${e.number} deleted`);
              navigate(`/jobs/${jobId}?tab=estimates`);
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
    </div>
  );
}

function SendDialog({ estimate, job, onClose, onSent }: { estimate: Estimate; job: JobDetail; onClose: () => void; onSent: (e: Estimate) => void }) {
  const toast = useToast();
  const { mailFrom, user } = useSession();
  const [to, setTo] = useState(job.contact.email ?? '');
  const [subject, setSubject] = useState('Your roofing estimate from NC Farmer Roofing');
  const [body, setBody] = useState(
    `Hi ${job.contact.firstName},\n\nThank you for the opportunity to earn your business! Your estimate for ${job.property.address.split(',')[0]} is ready. You can read it, choose your color, and sign it right from your phone or computer:\n\n{{link}}\n\nIf you have any questions, just reply to this email or give me a call.\n\n${user?.name ?? ''}\nNC Farmer Roofing`,
  );
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const e = await api.post<Estimate>(`/api/estimates/${estimate.id}/send`, { to, subject, body });
      toast(`Estimate sent to ${to}`);
      onSent(e);
    } catch (err) {
      toast(errorText(err), 'error');
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Send estimate #${estimate.number}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !mailFrom || !to.trim()} onClick={() => void send()}>
            {busy ? 'Sending…' : 'Send'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {!mailFrom && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">The company mailbox isn&apos;t connected (Settings → Email sending), so use Copy signing link and text it instead.</p>}
        {mailFrom && <p className="text-sm text-slate-500">Sent from {mailFrom}; replies come to you. {'{{link}}'} is replaced by the signing link.</p>}
        <Field label="To">{(fid) => <input id={fid} type="email" className={inputClass} value={to} onChange={(ev) => setTo(ev.target.value)} />}</Field>
        <Field label="Subject">{(fid) => <input id={fid} className={inputClass} value={subject} onChange={(ev) => setSubject(ev.target.value)} />}</Field>
        <Field label="Message">{(fid) => <textarea id={fid} rows={9} className={inputClass} value={body} onChange={(ev) => setBody(ev.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

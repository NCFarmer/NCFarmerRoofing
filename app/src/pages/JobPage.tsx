import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { JobDetail } from '../types';
import { BUILT_STAGES, JOB_TYPES, JOB_TYPE_LABELS, ROOF_SYSTEMS, STAGE_LABELS, type Stage } from '../../../shared/constants';
import { useMoveStage, useUsers } from '../hooks';
import { directionsUrl, fmtDate, fmtDateTime, fmtMoney, daysLabel, localDay, telHref, fmtPhone } from '../format';
import { StageSelect } from '../components/StageSelect';
import { Badge, Button, ConfirmDialog, ErrorBox, Field, Spinner, cx, inputClass, useToast } from '../components/ui';
import { PhotosTab } from '../components/PhotosTab';
import { FilesTab } from '../components/FilesTab';
import { NotesTab } from '../components/NotesTab';
import { InvoicesTab } from './InvoicePage';
import { EstimatesTab } from './EstimatePage';
import { EmailDialog } from '../components/EmailDialog';
import { useUpdateParams } from '../useUpdateParams';
import { CrewJobView, IssuesPanel } from './CrewPages';
import { useSession } from '../session';

type InsuranceForm = {
  jobType: string;
  totalValue: string;
  paidAt: string;
  soldAt: string;
  inspectionDate: string;
  insuranceCompany: string;
  claimNumber: string;
  dateOfLoss: string;
  adjusterName: string;
  adjusterPhone: string;
  adjusterMeetingDate: string;
  claimDecision: string;
  buildDate: string;
  roofSystem: string;
  crewUserIds: number[];
  acvReceived: boolean;
  depreciationReceived: boolean;
  paidInFull: boolean;
};

/** Stored as ISO; datetime-local inputs want local "YYYY-MM-DDTHH:mm". */
function toLocalInput(iso: string | null) {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function formFrom(j: JobDetail): InsuranceForm {
  return {
    jobType: j.jobType,
    totalValue: j.totalValueCents === null ? '' : String(j.totalValueCents / 100),
    paidAt: j.paidAt ?? '',
    soldAt: j.soldAt ?? '',
    inspectionDate: toLocalInput(j.inspectionDate),
    insuranceCompany: j.insuranceCompany ?? '',
    claimNumber: j.claimNumber ?? '',
    dateOfLoss: j.dateOfLoss ?? '',
    adjusterName: j.adjusterName ?? '',
    adjusterPhone: j.adjusterPhone ?? '',
    adjusterMeetingDate: toLocalInput(j.adjusterMeetingDate),
    claimDecision: j.claimDecision ?? '',
    buildDate: j.buildDate ?? '',
    roofSystem: j.roofSystem ?? '',
    crewUserIds: j.crewUserIds,
    acvReceived: j.acvReceived,
    depreciationReceived: j.depreciationReceived,
    paidInFull: j.paidInFull,
  };
}

function InsuranceSection({ job }: { job: JobDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const users = useUsers();
  const crewOptions = useMemo(() => (users.data ?? []).filter((u) => u.role === 'crew' && (u.active || job.crewUserIds.includes(u.id))), [users.data, job.crewUserIds]);
  const [form, setForm] = useState<InsuranceForm>(() => formFrom(job));
  const [saved, setSaved] = useState<InsuranceForm>(() => formFrom(job));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const editable = job.permissions.edit;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  // Open on desktop; folded on phones so the photos are one short scroll away.
  const [open, setOpen] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  const summary = [
    JOB_TYPE_LABELS[job.jobType],
    job.totalValueCents !== null && fmtMoney(job.totalValueCents),
    job.insuranceCompany,
    job.claimNumber && `Claim ${job.claimNumber}`,
    job.claimDecision && `Claim ${job.claimDecision}`,
  ]
    .filter(Boolean)
    .join(' · ');

  useEffect(() => {
    // Pick up changes made elsewhere, unless the person is mid-edit.
    if (!dirty) {
      const f = formFrom(job);
      setForm(f);
      setSaved(f);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job]);

  const text = (k: keyof InsuranceForm, label: string, type = 'text') => (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          type={type}
          disabled={!editable}
          className={inputClass}
          value={form[k] as string}
          onChange={(e) => {
            setJustSaved(false);
            setForm({ ...form, [k]: e.target.value });
          }}
        />
      )}
    </Field>
  );
  const check = (k: 'acvReceived' | 'depreciationReceived' | 'paidInFull', label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        disabled={!editable}
        checked={form[k]}
        onChange={(e) => {
          setJustSaved(false);
          const next = { ...form, [k]: e.target.checked };
          // Ticking Paid in full fills in today's date (editable); unticking clears it.
          if (k === 'paidInFull') next.paidAt = e.target.checked ? form.paidAt || localDay(new Date().toISOString()) : '';
          setForm(next);
        }}
        className="h-4 w-4"
      />
      {label}
    </label>
  );

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        ...form,
        inspectionDate: form.inspectionDate ? new Date(form.inspectionDate).toISOString() : null,
        adjusterMeetingDate: form.adjusterMeetingDate ? new Date(form.adjusterMeetingDate).toISOString() : null,
      };
      await api.put(`/api/jobs/${job.id}`, body);
      setSaved(form);
      setJustSaved(true);
      await qc.invalidateQueries({ queryKey: ['job', job.id] });
      // Value, type and paid status show on the board, the contact page and the revenue wheels.
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      void qc.invalidateQueries({ queryKey: ['contact', job.contact.id] });
      void qc.invalidateQueries({ queryKey: ['revenue'] });
    } catch (err) {
      setError(errorText(err));
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Insurance details">
      <h2 className="text-base font-semibold">
        <button type="button" aria-expanded={open} aria-controls="insurance-form" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 text-left">
          <span aria-hidden className={cx('inline-block text-slate-500 transition-transform', open && 'rotate-90')}>
            ▸
          </span>
          Insurance and job details
          {!open && <span className="ml-auto truncate text-sm font-normal text-slate-500">{summary || 'Tap to open'}</span>}
        </button>
      </h2>
      <form
        id="insurance-form"
        hidden={!open}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="mt-3 flex flex-col gap-3"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Job type">
            {(id) => (
              <select
                id={id}
                disabled={!editable}
                className={inputClass}
                value={form.jobType}
                onChange={(e) => {
                  setJustSaved(false);
                  setForm({ ...form, jobType: e.target.value });
                }}
              >
                {JOB_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {JOB_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Total job value ($)" hint="Counts toward revenue on the deposit date.">
            {(id) => (
              <input
                id={id}
                inputMode="decimal"
                placeholder="e.g. 14,500"
                disabled={!editable}
                className={inputClass}
                value={form.totalValue}
                onChange={(e) => {
                  setJustSaved(false);
                  setForm({ ...form, totalValue: e.target.value });
                }}
              />
            )}
          </Field>
          <div>
            {text('soldAt', 'Deposit date', 'date')}
            <p className="mt-1 text-xs text-slate-500">Filled in when the job reaches Job scheduled. The job value counts toward revenue in this date's quarter.</p>
          </div>
          {text('inspectionDate', 'Inspection date', 'datetime-local')}
          {text('insuranceCompany', 'Insurance company')}
          {text('claimNumber', 'Claim number')}
          {text('dateOfLoss', 'Date of loss', 'date')}
          {text('adjusterName', 'Adjuster name')}
          {text('adjusterPhone', 'Adjuster phone', 'tel')}
          {text('adjusterMeetingDate', 'Adjuster meeting', 'datetime-local')}
          <Field label="Claim decision">
            {(id) => (
              <select
                id={id}
                disabled={!editable}
                className={inputClass}
                value={form.claimDecision}
                onChange={(e) => {
                  setJustSaved(false);
                  setForm({ ...form, claimDecision: e.target.value });
                }}
              >
                <option value="">Not decided</option>
                <option value="approved">Approved</option>
                <option value="denied">Denied</option>
              </select>
            )}
          </Field>
          {text('buildDate', 'Build date', 'date')}
          <div className="sm:col-span-2">
            <Field label="Roof system">
              {(id) => (
                <select
                  id={id}
                  disabled={!editable}
                  className={inputClass}
                  value={form.roofSystem}
                  onChange={(e) => {
                    setJustSaved(false);
                    setForm({ ...form, roofSystem: e.target.value });
                  }}
                >
                  <option value="">Not picked: the default roof system (Settings → Email sending)</option>
                  {[...ROOF_SYSTEMS, ...(form.roofSystem && !(ROOF_SYSTEMS as readonly string[]).includes(form.roofSystem) ? [form.roofSystem] : [])].map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <p className="mt-1 text-xs text-slate-500">
              Printed on the warranty certificate.{' '}
              {job.permissions.invoices && (
                <a href={`/api/jobs/${job.id}/warranty.pdf`} target="_blank" rel="noreferrer" className="font-medium text-brand-800 underline" data-testid="warranty-link">
                  View warranty certificate
                </a>
              )}
            </p>
          </div>
        </div>
        {crewOptions.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-sm font-medium text-slate-700">Crew</legend>
            <div className="flex flex-wrap gap-3">
              {crewOptions.map((u) => (
                <label key={u.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={!editable}
                    className="h-4 w-4"
                    checked={form.crewUserIds.includes(u.id)}
                    onChange={(e) => {
                      setJustSaved(false);
                      setForm({ ...form, crewUserIds: e.target.checked ? [...form.crewUserIds, u.id] : form.crewUserIds.filter((x) => x !== u.id) });
                    }}
                  />
                  {u.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="flex flex-wrap gap-4">
          {check('acvReceived', 'ACV check received')}
          {check('depreciationReceived', 'Depreciation received')}
          {check('paidInFull', 'Paid in full')}
        </div>
        {form.paidInFull && <div className="sm:w-1/2">{text('paidAt', 'Paid date', 'date')}</div>}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        {editable && (
          <div className="flex items-center justify-end gap-3">
            <span className="text-sm text-slate-500" aria-live="polite" data-testid="save-state">
              {dirty ? 'Unsaved changes' : justSaved ? 'Saved' : ''}
            </span>
            <Button type="submit" variant="primary" disabled={busy || !dirty}>
              {justSaved && !dirty ? 'Saved ✓' : 'Save'}
            </Button>
          </div>
        )}
      </form>
    </section>
  );
}

function HistoryList({ job }: { job: JobDetail }) {
  return (
    <ol className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Stage history">
      {job.history.map((h) => (
        <li key={h.id} data-testid="history-row" className="flex flex-col gap-0.5 p-3 text-sm sm:flex-row sm:items-center sm:gap-3">
          <span className="font-medium">
            {h.fromStage ? (
              <>
                {STAGE_LABELS[h.fromStage]} → {STAGE_LABELS[h.toStage]}
              </>
            ) : (
              <>Created in {STAGE_LABELS[h.toStage]}</>
            )}
          </span>
          <span className="text-slate-500 sm:ml-auto">
            {h.userName} · {fmtDateTime(h.at)}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function JobPage() {
  const { id } = useParams();
  const jobId = Number(id);
  const [params] = useSearchParams();
  const updateParams = useUpdateParams();
  const requested = (['photos', 'notes', 'files', 'estimates', 'invoices', 'history'] as const).find((t) => t === params.get('tab')) ?? 'photos';
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const move = useMoveStage();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const { user } = useSession();
  const q = useQuery({ queryKey: ['job', jobId], queryFn: () => api.get<JobDetail>(`/api/jobs/${jobId}`) });

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const job = q.data;
  if (user.role === 'crew') return <CrewJobView job={job} />;
  const tab = (requested === 'invoices' || requested === 'estimates') && !job.permissions.invoices ? 'photos' : requested;
  const name = `${job.contact.firstName} ${job.contact.lastName}`.trim();

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['job', jobId] });
    await qc.invalidateQueries({ queryKey: ['jobs'] });
    await qc.invalidateQueries({ queryKey: ['contact', job.contact.id] });
  };

  const deniedAction = async (action: 're-inspection' | 'appeal' | 'lost') => {
    try {
      await api.post(`/api/jobs/${jobId}/denied-action`, { action });
      await refresh();
      toast(action === 're-inspection' ? 'Moved to Adjuster meeting scheduled' : action === 'appeal' ? 'Marked as appealing' : 'Closed as lost');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const reopen = async () => {
    try {
      await api.post(`/api/jobs/${jobId}/reopen`);
      await refresh();
      toast('Reopened as a new lead');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const deleteJob = async () => {
    try {
      await api.del(`/api/jobs/${jobId}`);
      setConfirmDelete(false);
      // Leave the page first, so nothing on it asks for the job that's gone.
      navigate(`/contacts/${job.contact.id}`);
      toast(`Job #${jobId} deleted`);
      // The deleted job's own cached data is left to expire: removing it while the page is still
      // on its way out would make the page ask the server for it again.
      setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['jobs'] });
        void qc.invalidateQueries({ queryKey: ['contact', job.contact.id] });
        void qc.invalidateQueries({ queryKey: ['contacts'] });
        void qc.invalidateQueries({ queryKey: ['revenue'] });
      }, 0);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const setTab = (t: string) => updateParams({ tab: t, photo: null, note: null });

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Job #{job.id}</p>
          <h1 className="text-xl font-semibold">
            <Link to={`/contacts/${job.contact.id}`} className="hover:underline">
              {name}
            </Link>
          </h1>
          <p className="text-sm text-slate-600">{job.property.address}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            {job.contact.phone && (
              <a href={telHref(job.contact.phone)} className="font-medium text-brand-800 underline">
                {fmtPhone(job.contact.phone)}
              </a>
            )}
            <a href={directionsUrl(job.property.address)} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-800 underline">
              Directions
            </a>
            {job.permissions.edit && (
              <button type="button" className="font-medium text-brand-800 underline" onClick={() => setEmailing(true)}>
                Email
              </button>
            )}
            <span className="text-slate-500">Rep: {job.contact.assignedRepName}</span>
            {job.crewNames.length > 0 && (
              <span data-testid="job-crew" className="text-slate-500">
                {BUILT_STAGES.includes(job.stage) ? 'Installed by' : 'Crew'}: {job.crewNames.join(', ')}
              </span>
            )}
            {job.stage === 'denied' && job.deniedAction === 'appeal' && <Badge tone="amber">Appealing</Badge>}
            {job.contact.archived && <Badge tone="amber">Contact archived</Badge>}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="job-value">
            <Badge tone={job.jobType === 'retail' ? 'amber' : 'blue'}>{JOB_TYPE_LABELS[job.jobType]}</Badge>
            {job.totalValueCents !== null && <span className="font-semibold">{fmtMoney(job.totalValueCents)}</span>}
            {job.paidInFull && <Badge tone="green">Paid{job.paidAt ? ` ${fmtDate(job.paidAt)}` : ''}</Badge>}
          </div>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-72">
          <label htmlFor="job-stage" className="text-sm font-medium text-slate-700">
            Stage
          </label>
          <StageSelect id="job-stage" value={job.stage} disabled={!job.permissions.edit} onChange={(s: Stage) => move.mutate({ jobId, stage: s })} label="Job stage" />
          <p className="text-xs text-slate-500">{daysLabel(job.stageEnteredAt)}</p>
          {job.permissions.edit && job.stage === 'denied' && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Denied actions">
              <Button small onClick={() => void deniedAction('re-inspection')}>
                Request re-inspection
              </Button>
              <Button small onClick={() => void deniedAction('appeal')} disabled={job.deniedAction === 'appeal'}>
                Appeal
              </Button>
              <Button small variant="danger" onClick={() => void deniedAction('lost')}>
                Close as lost
              </Button>
            </div>
          )}
          {job.permissions.edit && job.stage === 'closed_no_damage' && (
            <Button small variant="primary" onClick={() => void reopen()}>
              Reopen
            </Button>
          )}
          {job.permissions.delete && job.contactJobCount > 1 && (
            <Button small variant="ghost" className="self-start text-red-700" onClick={() => setConfirmDelete(true)}>
              Delete this job
            </Button>
          )}
        </div>
      </div>

      <IssuesPanel job={job} />

      <InsuranceSection job={job} />

      <div>
        <div role="tablist" aria-label="Job sections" className="scrollbar-thin mb-3 flex gap-1 overflow-x-auto border-b border-slate-200">
          {(
            [
              ['photos', 'Photos'],
              ['notes', 'Notes'],
              ['files', 'Files'],
              ['estimates', 'Estimates'],
              ['invoices', 'Invoices'],
              ['history', 'History'],
            ] as const
          )
            // Invoices: owners, office and the assigned rep only.
            .filter(([key]) => (key !== 'invoices' && key !== 'estimates') || job.permissions.invoices)
            .map(([key, label]) => (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={cx('-mb-px shrink-0 border-b-2 px-3.5 py-2 text-sm font-medium', tab === key ? 'border-brand-700 text-brand-900' : 'border-transparent text-slate-500 hover:text-slate-800')}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={tab}>
          {tab === 'photos' && <PhotosTab job={job} />}
          {tab === 'notes' && <NotesTab job={job} />}
          {tab === 'files' && <FilesTab job={job} />}
          {tab === 'estimates' && <EstimatesTab job={job} />}
          {tab === 'invoices' && <InvoicesTab job={job} />}
          {tab === 'history' && <HistoryList job={job} />}
        </div>
      </div>
      {emailing && (
        <EmailDialog
          jobs={[{ id: job.id, label: `Job #${job.id}` }]}
          defaultJobId={job.id}
          contactId={job.contact.id}
          homeownerName={name}
          homeownerEmail={job.contact.email}
          onClose={() => setEmailing(false)}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title={`Delete job #${job.id}?`}
          message={`This removes job #${job.id} for ${name}, with its photos, files and stage history. The homeowner and their other ${job.contactJobCount - 1 === 1 ? 'job stay' : 'jobs stay'}.`}
          confirmLabel="Delete job"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void deleteJob()}
        />
      )}
    </div>
  );
}

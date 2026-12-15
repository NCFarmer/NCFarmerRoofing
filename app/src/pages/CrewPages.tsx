import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { CrewBuild, Issue, JobDetail } from '../types';
import { ISSUE_KINDS, ISSUE_KIND_LABELS, STAGE_LABELS, type IssueKind } from '../../../shared/constants';
import { useSession } from '../session';
import { useUsers } from '../hooks';
import { directionsUrl, fmtDate, fmtDateTime, fmtPhone, localDay, smsHref, telHref } from '../format';
import { Badge, Button, ConfirmDialog, ErrorBox, Field, Modal, Spinner, cx, inputClass, useToast } from '../components/ui';
import { PhotosTab } from '../components/PhotosTab';
import { NotesTab } from '../components/NotesTab';
import { useUpdateParams } from '../useUpdateParams';

/*
 * The crew's app (two tabs: Builds and Needs attention), the crew's view of a job, and the
 * "Needs attention" panel everyone sees on a job page.
 */

const todayLocal = () => localDay(new Date().toISOString());

export function useIssues(status: 'open' | 'fixed' = 'open') {
  return useQuery({ queryKey: ['issues', status], queryFn: () => api.get<Issue[]>(`/api/issues${status === 'fixed' ? '?status=fixed' : ''}`) });
}

function refreshAll(qc: ReturnType<typeof useQueryClient>, jobId?: number) {
  void qc.invalidateQueries({ queryKey: ['issues'] });
  void qc.invalidateQueries({ queryKey: ['crew-builds'] });
  void qc.invalidateQueries({ queryKey: ['jobs'] });
  if (jobId) {
    void qc.invalidateQueries({ queryKey: ['job', jobId] });
    void qc.invalidateQueries({ queryKey: ['job-issues', jobId] });
    void qc.invalidateQueries({ queryKey: ['notes', jobId] });
  }
}

function ContactLinks({ phone, address }: { phone: string; address: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {phone && (
        <>
          <a href={telHref(phone)} className="font-medium text-brand-800 underline" onClick={(e) => e.stopPropagation()}>
            {fmtPhone(phone)}
          </a>
          <a href={smsHref(phone)} className="font-medium text-brand-800 underline" onClick={(e) => e.stopPropagation()}>
            Text
          </a>
        </>
      )}
      <a href={directionsUrl(address)} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-800 underline" onClick={(e) => e.stopPropagation()}>
        Directions
      </a>
    </div>
  );
}

// ---------------- Builds tab (crew) ----------------

function BuildCard({ b }: { b: CrewBuild }) {
  const today = todayLocal();
  return (
    <li data-testid="build-card" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <Link to={`/jobs/${b.id}`} className="block">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-base font-semibold">{b.address}</span>
          {b.stage === 'job_scheduled' && b.buildDate === today && <Badge tone="amber">Today</Badge>}
          {b.stage === 'build_complete' && <Badge tone="green">Complete</Badge>}
        </div>
        <p className="text-sm text-slate-600">
          {b.homeownerName}
          {' · '}
          {b.stage === 'build_complete' ? `Completed ${fmtDate(b.stageEnteredAt)}` : b.buildDate ? `Build ${fmtDate(b.buildDate)}` : 'Build date not set'}
        </p>
      </Link>
      <div className="mt-2">
        <ContactLinks phone={b.phone} address={b.address} />
      </div>
    </li>
  );
}

export function CrewBuildsPage() {
  const q = useQuery({ queryKey: ['crew-builds'], queryFn: () => api.get<{ toBuild: CrewBuild[]; completed: CrewBuild[] }>('/api/crew/builds') });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const { toBuild, completed } = q.data;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Builds</h1>
      <section aria-label="To build" className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">To build ({toBuild.length})</h2>
        {toBuild.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">No builds scheduled.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {toBuild.map((b) => (
              <BuildCard key={b.id} b={b} />
            ))}
          </ul>
        )}
      </section>
      {completed.length > 0 && (
        <section aria-label="Completed" className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Completed, last 30 days ({completed.length})</h2>
          <ul className="flex flex-col gap-2">
            {completed.map((b) => (
              <BuildCard key={b.id} b={b} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ---------------- Needs attention ----------------

function FixDialog({ issue, onClose }: { issue: Issue; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/issues/${issue.id}/fix`, { note });
      refreshAll(qc, issue.jobId);
      toast('Marked fixed. The office has been told.');
      onClose();
    } catch (err) {
      toast(errorText(err), 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Mark fixed: ${issue.kindLabel}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            Mark fixed
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-slate-700">{issue.description}</p>
        <Field label="What was done (optional)">
          {(id) => <textarea id={id} rows={3} className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Resealed the pipe boot, replaced 3 shingles…" />}
        </Field>
        <p className="text-xs text-slate-500">Tip: add photos of the fix in the job&apos;s Photos.</p>
      </div>
    </Modal>
  );
}

function ReportDialog({ job, issue, onClose }: { job: { id: number; crewUserIds?: number[] }; issue?: Issue; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const users = useUsers();
  const crew = (users.data ?? []).filter((u) => u.role === 'crew' && (u.active || u.id === issue?.assignedToId));
  const [kind, setKind] = useState<IssueKind>(issue?.kind ?? 'leak');
  const [description, setDescription] = useState(issue?.description ?? '');
  // A new problem goes to the crew that built the job, unless someone else is picked.
  const [assignedToId, setAssignedToId] = useState(issue ? (issue.assignedToId ? String(issue.assignedToId) : '') : '');
  const [defaulted, setDefaulted] = useState(!!issue);
  if (!defaulted && users.data) {
    const own = job.crewUserIds?.find((id) => users.data.some((u) => u.id === id && u.role === 'crew' && u.active));
    setDefaulted(true);
    if (own) setAssignedToId(String(own));
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { kind, description, assignedToId: assignedToId || null };
      if (issue) await api.put(`/api/issues/${issue.id}`, body);
      else await api.post(`/api/jobs/${job.id}/issues`, body);
      refreshAll(qc, job.id);
      toast(issue ? 'Saved' : 'Reported. The crew has been told.');
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={issue ? 'Edit problem' : 'Report a problem'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {issue ? 'Save' : 'Send to crew'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium text-slate-700">What kind of problem?</legend>
          <div className="flex flex-wrap gap-2">
            {ISSUE_KINDS.map((k) => (
              <label key={k} className={cx('flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm', kind === k ? 'border-brand-600 bg-brand-50' : 'border-slate-300')}>
                <input type="radio" name="issue-kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
                {ISSUE_KIND_LABELS[k]}
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="What's wrong">
          {(id) => <textarea id={id} rows={3} className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Water stain on the back bedroom ceiling after Tuesday's rain" />}
        </Field>
        <Field label="Who fixes it">
          {(id) => (
            <select id={id} className={inputClass} value={assignedToId} onChange={(e) => setAssignedToId(e.target.value)}>
              <option value="">Any crew</option>
              {crew.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

function IssueCard({ issue, showJob, canManage }: { issue: Issue; showJob?: boolean; canManage?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [dialog, setDialog] = useState<'fix' | 'edit' | 'delete' | null>(null);
  const reopen = async () => {
    try {
      await api.post(`/api/issues/${issue.id}/reopen`);
      refreshAll(qc, issue.jobId);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const remove = async () => {
    try {
      await api.del(`/api/issues/${issue.id}`);
      setDialog(null);
      refreshAll(qc, issue.jobId);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const open = issue.status === 'open';
  return (
    <li data-testid="issue-card" className={cx('rounded-2xl border bg-white p-4', open ? 'border-red-200' : 'border-slate-200')}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={open ? 'red' : 'green'}>{open ? issue.kindLabel : `Fixed · ${issue.kindLabel}`}</Badge>
        {showJob && (
          <Link to={`/jobs/${issue.jobId}`} className="font-semibold hover:underline">
            {issue.address}
          </Link>
        )}
      </div>
      <p className="mt-1.5 whitespace-pre-wrap text-sm text-slate-800">{issue.description}</p>
      {showJob && (
        <div className="mt-1.5 flex flex-col gap-1">
          <span className="text-sm text-slate-600">{issue.homeownerName}</span>
          <ContactLinks phone={issue.phone} address={issue.address} />
        </div>
      )}
      <p className="mt-1.5 text-xs text-slate-500">
        Reported by {issue.createdByName} · {fmtDateTime(issue.createdAt)} · For {issue.assignedToName ?? 'any crew'}
      </p>
      {!open && (
        <p className="mt-1 text-xs text-slate-600">
          Fixed by {issue.fixedByName} · {fmtDateTime(issue.fixedAt)}
          {issue.fixNote ? `: ${issue.fixNote}` : ''}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {open && (
          <Button small variant="primary" onClick={() => setDialog('fix')}>
            Mark fixed
          </Button>
        )}
        {canManage && open && (
          <Button small onClick={() => setDialog('edit')}>
            Edit
          </Button>
        )}
        {canManage && !open && (
          <Button small onClick={() => void reopen()}>
            Reopen
          </Button>
        )}
        {canManage && (
          <Button small variant="ghost" className="text-red-700" onClick={() => setDialog('delete')}>
            Delete
          </Button>
        )}
      </div>
      {dialog === 'fix' && <FixDialog issue={issue} onClose={() => setDialog(null)} />}
      {dialog === 'edit' && <ReportDialog job={{ id: issue.jobId }} issue={issue} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <ConfirmDialog title="Delete this problem?" message="It's removed from Needs attention. The notes on the job stay." confirmLabel="Delete" onCancel={() => setDialog(null)} onConfirm={() => void remove()} />
      )}
    </li>
  );
}

export function AttentionPage() {
  const { user } = useSession();
  const crew = user.role === 'crew';
  const [params] = useSearchParams();
  const updateParams = useUpdateParams();
  const status = !crew && params.get('show') === 'fixed' ? 'fixed' : 'open';
  const q = useIssues(status);
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">Needs attention</h1>
        {!crew && (
          <div className="ml-auto flex gap-1 rounded-lg bg-slate-100 p-1 text-sm" role="group" aria-label="Show">
            {(['open', 'fixed'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={status === s}
                onClick={() => updateParams({ show: s === 'fixed' ? 'fixed' : null })}
                className={cx('rounded-md px-3 py-1 font-medium', status === s ? 'bg-white shadow-sm' : 'text-slate-600')}
              >
                {s === 'open' ? 'Open' : 'Fixed'}
              </button>
            ))}
          </div>
        )}
      </div>
      {!crew && status === 'open' && <p className="text-sm text-slate-500">Report a leak or installation error from the job&apos;s page (Report a problem). The crew is told on their phone.</p>}
      {q.isLoading && <Spinner />}
      {q.error && <ErrorBox error={q.error} />}
      {q.data?.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{status === 'open' ? 'Nothing needs attention.' : 'Nothing fixed yet.'}</p>
      )}
      <ul className="flex flex-col gap-2" aria-label="Problems">
        {q.data?.map((i) => (
          <IssueCard key={i.id} issue={i} showJob canManage={!crew} />
        ))}
      </ul>
    </div>
  );
}

/** On a job's page: its open problems, and "Report a problem" for the people who can edit the job. */
export function IssuesPanel({ job }: { job: JobDetail }) {
  const q = useQuery({ queryKey: ['job-issues', job.id], queryFn: () => api.get<Issue[]>(`/api/jobs/${job.id}/issues`) });
  const [reporting, setReporting] = useState(false);
  const [showFixed, setShowFixed] = useState(false);
  const canManage = job.permissions.edit;
  const all = q.data ?? [];
  const open = all.filter((i) => i.status === 'open');
  const fixed = all.filter((i) => i.status === 'fixed');
  if (!canManage && open.length === 0) return null;
  return (
    <section aria-label="Needs attention" className={cx('flex flex-col gap-2 rounded-2xl border bg-white p-4', open.length ? 'border-red-200' : 'border-slate-200')}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Needs attention</h2>
        {open.length > 0 ? <Badge tone="red">{open.length} open</Badge> : <span className="text-sm text-slate-500">Nothing open</span>}
        {fixed.length > 0 && (
          <button type="button" className="text-sm font-medium text-brand-800 underline" onClick={() => setShowFixed(!showFixed)}>
            {showFixed ? 'Hide fixed' : `${fixed.length} fixed`}
          </button>
        )}
        {canManage && (
          <Button small className="ml-auto" onClick={() => setReporting(true)}>
            Report a problem
          </Button>
        )}
      </div>
      {(open.length > 0 || showFixed) && (
        <ul className="flex flex-col gap-2">
          {[...open, ...(showFixed ? fixed : [])].map((i) => (
            <IssueCard key={i.id} issue={i} canManage={canManage} />
          ))}
        </ul>
      )}
      {reporting && <ReportDialog job={job} onClose={() => setReporting(false)} />}
    </section>
  );
}

// ---------------- A job, as the crew sees it ----------------

export function CrewJobView({ job }: { job: JobDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [params] = useSearchParams();
  const updateParams = useUpdateParams();
  const tab = params.get('tab') === 'notes' ? 'notes' : 'photos';
  const [busy, setBusy] = useState(false);
  const name = `${job.contact.firstName} ${job.contact.lastName}`.trim();

  const move = async (stage: 'build_complete' | 'job_scheduled') => {
    setBusy(true);
    try {
      await api.post(`/api/jobs/${job.id}/stage`, { stage });
      refreshAll(qc, job.id);
      toast(stage === 'build_complete' ? 'Build marked complete. The office has been told.' : 'Moved back to Job scheduled');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Job #{job.id}</p>
        <h1 className="text-xl font-semibold">{job.property.address}</h1>
        <p className="text-sm text-slate-600">
          {name} · Rep: {job.contact.assignedRepName}
        </p>
        <ContactLinks phone={job.contact.phone} address={job.property.address} />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={job.stage === 'build_complete' ? 'green' : 'blue'}>{STAGE_LABELS[job.stage]}</Badge>
          {job.buildDate && <span className="text-slate-600">Build date: {fmtDate(job.buildDate)}</span>}
        </div>
        {job.crewBuild && job.stage === 'job_scheduled' && (
          <Button variant="primary" className="mt-1 py-3 text-base" disabled={busy} onClick={() => void move('build_complete')}>
            ✓ Mark build complete
          </Button>
        )}
        {job.crewBuild && job.stage === 'build_complete' && (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-emerald-800">Build complete ✓</span>
            <Button small variant="ghost" disabled={busy} onClick={() => void move('job_scheduled')}>
              Undo
            </Button>
          </div>
        )}
      </div>

      <IssuesPanel job={job} />

      <div>
        <div role="tablist" aria-label="Job sections" className="mb-3 flex gap-1 border-b border-slate-200">
          {(
            [
              ['photos', 'Photos'],
              ['notes', 'Notes'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={tab === key}
              onClick={() => updateParams({ tab: key, photo: null, note: null })}
              className={cx('-mb-px shrink-0 border-b-2 px-3.5 py-2 text-sm font-medium', tab === key ? 'border-brand-700 text-brand-900' : 'border-transparent text-slate-500 hover:text-slate-800')}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={tab}>
          {tab === 'photos' && <PhotosTab job={job} />}
          {tab === 'notes' && <NotesTab job={job} />}
        </div>
      </div>
    </div>
  );
}

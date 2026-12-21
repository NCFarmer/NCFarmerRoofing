import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { ContactDetail } from '../types';
import { DOC_TYPE_LABELS, JOB_TYPE_LABELS, LEAD_SOURCE_LABELS, STAGE_LABELS, BUILT_STAGES } from '../../../shared/constants';
import { directionsUrl, fmtDate, fmtMoney, fullAddress, smsHref, telHref, fmtPhone } from '../format';
import { Badge, Button, ConfirmDialog, ErrorBox, Field, Spinner, inputClass, useToast } from '../components/ui';
import { DocPreview } from '../components/DocPreview';
import { SatelliteView, StreetInput } from '../components/MapsWidgets';
import { EmailDialog } from '../components/EmailDialog';
import { VIA_LABELS, type EmailVia } from '../email';
import { DownloadLink } from '../components/DownloadLink';

type Addr = { street: string; city: string; state: string; zip: string; lat?: number | null; lng?: number | null };

function AddressForm({ initial, onSave, onCancel, submitLabel }: { initial: Addr; onSave: (a: Addr) => Promise<void>; onCancel: () => void; submitLabel: string }) {
  const [a, setA] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Typing by hand drops the picked suggestion's coordinates; the map looks the address up instead.
  const set = (k: 'city' | 'state' | 'zip') => (e: React.ChangeEvent<HTMLInputElement>) => setA({ ...a, [k]: e.target.value, lat: null, lng: null });
  return (
    <form
      noValidate
      className="mt-2 grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-6"
      onSubmit={async (e) => {
        e.preventDefault();
        const missing = (['street', 'city', 'state', 'zip'] as const).filter((k) => !a[k].trim());
        if (missing.length) {
          setError(`Please fill in: ${missing.map((m) => (m === 'zip' ? 'ZIP' : m[0].toUpperCase() + m.slice(1))).join(', ')}.`);
          return;
        }
        setBusy(true);
        try {
          await onSave(a);
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="sm:col-span-6">
        <Field label="Street">
          {(id) => (
            <StreetInput
              id={id}
              value={a.street}
              onChange={(v) => setA({ ...a, street: v, lat: null, lng: null })}
              onPick={(p) => setA({ street: p.street, city: p.city || a.city, state: p.state || a.state, zip: p.zip || a.zip, lat: p.lat, lng: p.lng })}
            />
          )}
        </Field>
      </div>
      <div className="sm:col-span-3">
        <Field label="City">{(id) => <input id={id} className={inputClass} value={a.city} onChange={set('city')} />}</Field>
      </div>
      <div className="sm:col-span-1">
        <Field label="State">{(id) => <input id={id} className={inputClass} value={a.state} onChange={set('state')} />}</Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="ZIP">{(id) => <input id={id} className={inputClass} value={a.zip} onChange={set('zip')} inputMode="numeric" />}</Field>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 sm:col-span-6">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 sm:col-span-6">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function ContactPage() {
  const { id } = useParams();
  const contactId = Number(id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['contact', contactId], queryFn: () => api.get<ContactDetail>(`/api/contacts/${contactId}`) });
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [addingProperty, setAddingProperty] = useState(false);
  const [editingProperty, setEditingProperty] = useState<number | null>(null);
  // "+ Another job" asks first: a homeowner's first job already exists, so this makes a second card.
  const [confirmJobFor, setConfirmJobFor] = useState<{ id: number; street: string; count: number } | null>(null);
  const [preview, setPreview] = useState<{ id: number; fileName: string; mimeType: string } | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [openEmail, setOpenEmail] = useState<number | null>(null);
  const emails = useQuery({
    queryKey: ['emails', contactId],
    queryFn: () =>
      api.get<{ id: number; subject: string; body: string; via: string; toAddress: string | null; templateName: string | null; attachment: string | null; createdAt: string; sentByName: string }[]>(
        `/api/contacts/${contactId}/emails`,
      ),
    enabled: !!q.data?.canEdit,
  });

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['contact', contactId] });
    await qc.invalidateQueries({ queryKey: ['contacts'] });
    await qc.invalidateQueries({ queryKey: ['jobs'] });
  };

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const c = q.data;

  const archive = async (archived: boolean) => {
    try {
      await api.post(`/api/contacts/${c.id}/${archived ? 'archive' : 'restore'}`);
      setConfirmArchive(false);
      await refresh();
      toast(archived ? 'Contact archived' : 'Contact restored');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const addJob = async (propertyId: number) => {
    try {
      const res = await api.post<{ jobId: number }>(`/api/properties/${propertyId}/jobs`);
      await refresh();
      toast('Job added in New lead');
      navigate(`/jobs/${res.jobId}`);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="mr-auto min-w-0">
          <h1 className="text-xl font-semibold">
            {c.firstName} {c.lastName}
          </h1>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <Badge>{LEAD_SOURCE_LABELS[c.leadSource]}</Badge>
            {c.stormTag && <Badge tone="blue">{c.stormTag}</Badge>}
            {c.archived && <Badge tone="amber">Archived</Badge>}
          </div>
        </div>
        {c.canEdit && (
          <>
            <Link to={`/contacts/${c.id}/edit`} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-50">
              Edit
            </Link>
            {c.archived ? (
              <Button onClick={() => void archive(false)}>Restore</Button>
            ) : (
              <Button onClick={() => setConfirmArchive(true)}>Archive</Button>
            )}
          </>
        )}
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-slate-500">Phone</dt>
            <dd className="font-medium">{fmtPhone(c.phone) || "—"}</dd>
            <dd className="mt-1.5 flex gap-2">
              {c.phone && (
                <>
                  <a href={telHref(c.phone)} className="inline-flex items-center rounded-lg bg-brand-800 px-3 py-1.5 text-sm font-medium text-white">
                    Call
                  </a>
                  <a href={smsHref(c.phone)} className="inline-flex items-center rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium">
                    Text
                  </a>
                </>
              )}
              {c.canEdit && (
                <button type="button" onClick={() => setEmailing(true)} className="inline-flex items-center rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium">
                  Email
                </button>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Email</dt>
            <dd className="font-medium break-all">{c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : '—'}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Assigned rep</dt>
            <dd className="font-medium">{c.assignedRepName}</dd>
          </div>
          {c.notes && (
            <div className="sm:col-span-2">
              <dt className="text-slate-500">Notes</dt>
              <dd className="whitespace-pre-wrap">{c.notes}</dd>
            </div>
          )}
        </dl>
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold">Properties</h2>
          {c.canEdit && !addingProperty && (
            <Button small onClick={() => setAddingProperty(true)}>
              + Add property
            </Button>
          )}
        </div>
        {addingProperty && (
          <AddressForm
            initial={{ street: '', city: '', state: 'NC', zip: '' }}
            submitLabel="Add property"
            onCancel={() => setAddingProperty(false)}
            onSave={async (a) => {
              await api.post(`/api/contacts/${c.id}/properties`, a);
              setAddingProperty(false);
              await refresh();
              toast('Property added with a new lead');
            }}
          />
        )}
        <ul className="mt-2 flex flex-col gap-3">
          {c.properties.map((p) => (
            <li key={p.id} data-testid="property" className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-start gap-2">
                <div className="mr-auto min-w-0 font-medium">{fullAddress(p)}</div>
                <a
                  href={directionsUrl(fullAddress(p))}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium"
                >
                  Directions
                </a>
                {c.canEdit && (
                  <>
                    <Button small variant="ghost" onClick={() => setEditingProperty(p.id)}>
                      Edit address
                    </Button>
                    <Button small onClick={() => setConfirmJobFor({ id: p.id, street: p.street, count: p.jobs.length })}>
                      + Another job
                    </Button>
                  </>
                )}
              </div>
              <SatelliteView
                className="mt-3 h-48 sm:h-64"
                address={fullAddress(p)}
                lat={p.lat}
                lng={p.lng}
                propertyId={p.id}
                canSave={c.canEdit}
                onLocated={() => void qc.invalidateQueries({ queryKey: ['contact', contactId] })}
              />
              {editingProperty === p.id && (
                <AddressForm
                  initial={{ street: p.street, city: p.city, state: p.state, zip: p.zip, lat: p.lat, lng: p.lng }}
                  submitLabel="Save address"
                  onCancel={() => setEditingProperty(null)}
                  onSave={async (a) => {
                    await api.put(`/api/properties/${p.id}`, a);
                    setEditingProperty(null);
                    await refresh();
                    toast('Address saved');
                  }}
                />
              )}
              <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-100">
                {p.jobs.map((j) => (
                  <li key={j.id}>
                    <Link to={`/jobs/${j.id}`} data-testid="job-row" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-slate-50">
                      <span className="whitespace-nowrap font-medium">Job #{j.id}</span>
                      <Badge tone="green">{STAGE_LABELS[j.stage]}</Badge>
                      <span className="text-slate-500">{JOB_TYPE_LABELS[j.jobType]}</span>
                      {j.totalValueCents !== null && <span className="font-medium">{fmtMoney(j.totalValueCents)}</span>}
                      {j.paidInFull && <Badge tone="green">Paid</Badge>}
                      {j.claimNumber && <span className="text-slate-500">Claim {j.claimNumber}</span>}
                      {j.crewNames.length > 0 && (
                        <span data-testid="job-crew" className="text-slate-700">
                          {BUILT_STAGES.includes(j.stage) ? 'Installed by' : 'Crew'}: <span className="font-medium">{j.crewNames.join(', ')}</span>
                        </span>
                      )}
                      <span className="ml-auto text-xs text-slate-500">Opened {fmtDate(j.createdAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>

      {c.canEdit && (
        <section aria-label="Emails">
          <h2 className="mb-2 text-base font-semibold">Emails</h2>
          {emails.data?.length === 0 && <p className="text-sm text-slate-500">No emails yet.</p>}
          {!!emails.data?.length && (
            <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
              {emails.data.map((e) => (
                <li key={e.id} data-testid="email-row" className="p-3 text-sm">
                  <button type="button" className="flex w-full flex-wrap items-baseline gap-x-2 text-left" onClick={() => setOpenEmail(openEmail === e.id ? null : e.id)} aria-expanded={openEmail === e.id}>
                    <span className="font-medium">{e.subject}</span>
                    <span className="text-xs text-slate-500">
                      {e.via === 'auto' ? 'Sent automatically (stage change)' : e.via === 'crm' ? 'Sent from the CRM' : e.via === 'myoutlook' ? 'Sent from Outlook' : e.via === 'copy' ? 'Copied' : `Opened in ${VIA_LABELS[e.via as EmailVia] ?? e.via}`}
                      {e.toAddress ? ` · to ${e.toAddress}` : ''} · {e.sentByName} · {fmtDate(e.createdAt)}
                      {e.attachment ? ` · 📎 ${e.attachment}` : ''}
                    </span>
                  </button>
                  {openEmail === e.id && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-2.5 text-slate-700">{e.body}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section>
        <h2 className="mb-2 text-base font-semibold">Files across all jobs</h2>
        {c.documents.length === 0 ? (
          <p className="text-sm text-slate-500">No files yet.</p>
        ) : (
          <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Contact files">
            {c.documents.map((d) => (
              <li key={d.id} data-testid="contact-file" className="flex flex-wrap items-center gap-2 p-3 text-sm">
                <div className="mr-auto min-w-0">
                  <div className="truncate font-medium">{d.fileName}</div>
                  <div className="text-xs text-slate-500">
                    {DOC_TYPE_LABELS[d.type]} · Job #{d.jobId} · {d.address}
                  </div>
                </div>
                <Button small onClick={() => setPreview(d)}>
                  Preview
                </Button>
                <DownloadLink href={`/api/documents/${d.id}/file?download=1`} fileName={d.fileName} className="inline-flex items-center rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-medium">
                  Download
                </DownloadLink>
              </li>
            ))}
          </ul>
        )}
      </section>

      {confirmArchive && (
        <ConfirmDialog
          title="Archive contact?"
          message={`${c.firstName} ${c.lastName} will be hidden from lists and the board. You can restore them from the Archived filter.`}
          confirmLabel="Archive"
          onCancel={() => setConfirmArchive(false)}
          onConfirm={() => void archive(true)}
        />
      )}
      {confirmJobFor && (
        <ConfirmDialog
          tone="primary"
          title="Start another job here?"
          message={
            <>
              {confirmJobFor.street} already has {confirmJobFor.count === 1 ? 'a job' : `${confirmJobFor.count} jobs`}. This adds a <strong>separate</strong> job (its own card on the
              board, starting in New lead), for example a new claim after another storm. To fill in details for the existing job, open its row instead.
            </>
          }
          confirmLabel="Add another job"
          onCancel={() => setConfirmJobFor(null)}
          onConfirm={() => {
            const id = confirmJobFor.id;
            setConfirmJobFor(null);
            void addJob(id);
          }}
        />
      )}
      {preview && <DocPreview doc={preview} onClose={() => setPreview(null)} />}
      {emailing && (
        <EmailDialog
          jobs={c.properties.flatMap((p) => p.jobs.map((j) => ({ id: j.id, label: `Job #${j.id} · ${p.street} · ${STAGE_LABELS[j.stage]}`, createdAt: j.createdAt })))}
          // The newest job is the usual subject.
          defaultJobId={Math.max(...c.properties.flatMap((p) => p.jobs.map((j) => j.id)))}
          contactId={c.id}
          homeownerName={`${c.firstName} ${c.lastName}`.trim()}
          homeownerEmail={c.email}
          onClose={() => setEmailing(false)}
        />
      )}
    </div>
  );
}

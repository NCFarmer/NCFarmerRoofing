import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { JobDetail } from '../types';
import { fmtDate } from '../format';
import { copyText } from '../share';
import { useSession } from '../session';
import { Badge, Button, ConfirmDialog, Field, Modal, Spinner, inputClass, useToast } from './ui';
import { PdfPreview } from './DocPreview';
import { WORK_ORDER_FIELDS, WORK_ORDER_STATUS_LABELS, type WorkOrderFields } from '../../../shared/workOrders';

export interface WorkOrder {
  id: number;
  jobId: number;
  fields: WorkOrderFields;
  status: 'draft' | 'sent' | 'signed' | 'void';
  repName: string | null;
  createdAt: string;
  sentAt: string | null;
  sentTo: string | null;
  viewedAt: string | null;
  signedAt: string | null;
  signedName: string | null;
  signedDocumentId: number | null;
  signPath: string;
}

const TONE = { draft: 'slate', sent: 'amber', signed: 'green', void: 'red' } as const;

/** Job page → Estimates: the Work Order Agreement, filled in from the job and signed online. */
export function WorkOrderCard({ job }: { job: JobDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['work-orders', job.id];
  const list = useQuery({ queryKey: key, queryFn: () => api.get<WorkOrder[]>(`/api/jobs/${job.id}/work-orders`) });
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<WorkOrderFields | null>(null);
  const [dialog, setDialog] = useState<null | 'send' | 'void'>(null);
  const [previewing, setPreviewing] = useState<number | null>(null);

  const active = list.data?.find((w) => w.status === 'draft' || w.status === 'sent') ?? null;
  const signed = list.data?.filter((w) => w.status === 'signed') ?? [];
  useEffect(() => setFields(active ? active.fields : null), [active?.id, active?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !!active && !!fields && WORK_ORDER_FIELDS.some(({ key: k }) => fields[k] !== active.fields[k]);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (active && dirty) await api.put(`/api/work-orders/${active.id}`, { fields });
  };

  if (list.isLoading) return <Spinner />;

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3" aria-label="Work order" data-testid="work-order">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-semibold">Work order agreement</h2>
        {active && <Badge tone={TONE[active.status]}>{WORK_ORDER_STATUS_LABELS[active.status]}</Badge>}
        {active?.status === 'sent' && active.viewedAt && <Badge tone="blue">Opened</Badge>}
        {!active && (
          <Button variant="primary" small disabled={busy} onClick={() => void run(async () => (await api.post(`/api/jobs/${job.id}/work-orders`), await refresh()))}>
            + Work order
          </Button>
        )}
      </div>

      {active && fields && (
        <>
          <p className="text-sm text-slate-500">Filled in from this job; anything the job doesn't have is left blank. Change anything before sending. The homeowner can fill in blanks you leave empty (like the policy #) when they sign, or leave them.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {WORK_ORDER_FIELDS.map(({ key: k, label }) => (
              <div key={k} className={k === 'address' ? 'sm:col-span-2' : ''}>
                <Field label={label}>{(id) => <input id={id} className={inputClass} value={fields[k]} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} />}</Field>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {dirty && (
              <Button disabled={busy} onClick={() => void run(async () => (await save(), await refresh(), toast('Work order saved')))}>
                Save
              </Button>
            )}
            <Button disabled={busy} onClick={() => void run(async () => (await save(), await refresh(), setPreviewing(Date.now())))}>
              Preview PDF
            </Button>
            <Button
              disabled={busy}
              data-testid="work-order-sign-here"
              onClick={() => {
                // Opened right away (before the request) so the phone doesn't block it as a pop-up.
                const win = window.open('about:blank', '_blank');
                void run(async () => {
                  try {
                    await save();
                    const r = await api.post<WorkOrder & { url: string }>(`/api/work-orders/${active.id}/link`);
                    if (win) win.location.href = r.url;
                    else window.location.href = r.url;
                  } catch (err) {
                    win?.close();
                    throw err;
                  }
                  await refresh();
                });
              }}
            >
              Sign here now
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await save();
                  const r = await api.post<WorkOrder & { url: string }>(`/api/work-orders/${active.id}/link`);
                  await copyText(r.url);
                  toast('Signing link copied. Paste it into a text to the homeowner.');
                  await refresh();
                })
              }
            >
              Copy link
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void run(async () => (await save(), await refresh(), setDialog('send')))}>
              {active.status === 'sent' ? 'Email again' : 'Email to sign'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setDialog('void')}>
              Void
            </Button>
          </div>
        </>
      )}

      {signed.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200" aria-label="Signed work orders">
          {signed.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-2 p-2.5 text-sm">
              <Badge tone="green">Signed {fmtDate(w.signedAt)}</Badge>
              <span className="text-slate-600">by {w.signedName}</span>
              <Button small className="ml-auto" onClick={() => setPreviewing(-w.id)}>
                View signed copy
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!active && signed.length === 0 && <p className="text-sm text-slate-500">No work order yet. It's filled in from this job, and the homeowner signs it on their phone or yours.</p>}

      {dialog === 'send' && active && <SendWorkOrder workOrder={active} job={job} onClose={() => setDialog(null)} onSent={() => (setDialog(null), void refresh())} />}
      {dialog === 'void' && active && (
        <ConfirmDialog
          title="Void this work order?"
          message="Its signing link stops working. You can start a new one afterwards."
          confirmLabel="Void work order"
          onCancel={() => setDialog(null)}
          onConfirm={() => void run(async () => (await api.post(`/api/work-orders/${active.id}/void`), setDialog(null), await refresh(), toast('Work order voided')))}
        />
      )}
      {previewing !== null && (() => {
        const id = previewing < 0 ? -previewing : active?.id;
        if (!id) return null;
        return <PdfPreview title="Work order" url={`/api/work-orders/${id}/pdf?v=${Date.now()}`} downloadUrl={`/api/work-orders/${id}/pdf?download=1`} onClose={() => setPreviewing(null)} />;
      })()}
    </section>
  );
}

function SendWorkOrder({ workOrder, job, onClose, onSent }: { workOrder: WorkOrder; job: JobDetail; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const { mailFrom } = useSession();
  const [to, setTo] = useState(workOrder.fields.email || job.contact.email || '');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await api.post(`/api/work-orders/${workOrder.id}/send`, { to });
      toast(`Work order sent to ${to}`);
      onSent();
    } catch (err) {
      toast(errorText(err), 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Email the work order"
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
        {!mailFrom && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">The company mailbox isn&apos;t connected (Settings → Email sending), so use Copy link and text it instead.</p>}
        {mailFrom && <p className="text-sm text-slate-500">A short email with the signing link, sent from {mailFrom}; replies come to you.</p>}
        <Field label="To">{(fid) => <input id={fid} type="email" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

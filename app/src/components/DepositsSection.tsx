import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { Deposit, JobDetail } from '../types';
import { fmtDateTime, fmtMoney } from '../format';
import { copyText } from '../share';
import { useSession } from '../session';
import { Badge, Button, ConfirmDialog, Field, inputClass, useToast } from './ui';
import { EmailDialog } from './EmailDialog';

/*
 * Deposit pay links on a job (Invoices tab). Type an amount, then text, email or copy the link to
 * the homeowner. It opens a secure Stripe page; when the money comes in, the job is noted and the
 * rep and owners are told.
 */

const STATUS: Record<Deposit['status'], { label: string; tone: 'slate' | 'green' | 'amber' | 'red' }> = {
  open: { label: 'Not paid yet', tone: 'slate' },
  pending: { label: 'Processing', tone: 'amber' },
  paid: { label: 'Paid', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  canceled: { label: 'Turned off', tone: 'slate' },
};

export function DepositsSection({ job }: { job: JobDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { companyName } = useSession();
  const list = useQuery({ queryKey: ['deposits', job.id], queryFn: () => api.get<Deposit[]>(`/api/jobs/${job.id}/deposits`) });
  const [adding, setAdding] = useState(false);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailing, setEmailing] = useState<Deposit | null>(null);
  const [turningOff, setTurningOff] = useState<Deposit | null>(null);
  const [showOld, setShowOld] = useState(false);

  const name = `${job.contact.firstName} ${job.contact.lastName}`.trim();
  const url = (d: Deposit) => d.payUrl ?? `${window.location.origin}${d.payPath}`;
  const message = (d: Deposit) =>
    `Hi ${job.contact.firstName}, here is the secure link to pay your ${fmtMoney(d.amountCents)} deposit for ${job.property.street}:\n${url(d)}\n\nThank you,\n${companyName}`;
  const smsLink = (d: Deposit) => `sms:${job.contact.phone.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(message(d))}`;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post<Deposit>(`/api/jobs/${job.id}/deposits`, { amount, description });
      await qc.invalidateQueries({ queryKey: ['deposits', job.id] });
      setAdding(false);
      setAmount('');
      setDescription('');
      toast('Deposit link ready. Text, email or copy it to the homeowner.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (d: Deposit) => {
    if (await copyText(url(d))) toast('Deposit link copied');
    else window.prompt('Copy this deposit link:', url(d));
  };

  const turnOff = async (d: Deposit) => {
    try {
      await api.post(`/api/deposits/${d.id}/cancel`);
      setTurningOff(null);
      await qc.invalidateQueries({ queryKey: ['deposits', job.id] });
      toast('Link turned off');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const all = list.data ?? [];
  const shown = showOld ? all : all.filter((d) => d.status !== 'canceled');
  const hidden = all.length - shown.length;

  return (
    <section aria-label="Deposits" className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Deposits</h2>
        {!adding && (
          <Button small className="ml-auto" onClick={() => setAdding(true)}>
            + Request deposit
          </Button>
        )}
      </div>
      {all.length === 0 && !adding && <p className="text-sm text-slate-500">Send the homeowner a link to pay a deposit online.</p>}

      {adding && (
        <form
          className="flex flex-col gap-3 rounded-xl bg-slate-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Deposit amount ($)">
              {(id) => <input id={id} inputMode="decimal" className={inputClass} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="2,500" autoFocus />}
            </Field>
            <Field label="What it's for (optional)">
              {(id) => <input id={id} className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Materials deposit" maxLength={120} />}
            </Field>
          </div>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !amount.trim()}>
              Create link
            </Button>
          </div>
        </form>
      )}

      {shown.length > 0 && (
        <ul className="divide-y divide-slate-200 text-sm" aria-label="Deposit links">
          {shown.map((d) => {
            const st = STATUS[d.status];
            const usable = d.status === 'open' || d.status === 'failed';
            return (
              <li key={d.id} data-testid="deposit-row" className="flex flex-col gap-2 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{fmtMoney(d.amountCents)}</span>
                  {d.description && <span className="text-slate-600">{d.description}</span>}
                  <Badge tone={st.tone}>{st.label}</Badge>
                  <span className="text-xs text-slate-500 sm:ml-auto">
                    {d.status === 'paid' ? `Paid by ${d.methodLabel} · ${fmtDateTime(d.paidAt)}` : d.status === 'pending' ? `${d.methodLabel ?? 'Bank transfer'} clearing` : `${d.createdByName} · ${fmtDateTime(d.createdAt)}`}
                  </span>
                </div>
                {usable && (
                  <div className="flex flex-wrap gap-2">
                    {job.contact.phone && (
                      <a href={smsLink(d)} className="inline-flex items-center rounded-lg bg-brand-800 px-2.5 py-1.5 text-sm font-medium text-white hover:bg-brand-900">
                        Text link
                      </a>
                    )}
                    <Button small onClick={() => setEmailing(d)}>
                      Email link
                    </Button>
                    <Button small onClick={() => void copy(d)}>
                      Copy link
                    </Button>
                    <Button small variant="ghost" className="text-red-700" onClick={() => setTurningOff(d)}>
                      Turn off
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <button type="button" className="self-start text-sm font-medium text-brand-800 underline" onClick={() => setShowOld(true)}>
          Show {hidden} turned-off link{hidden === 1 ? '' : 's'}
        </button>
      )}

      {emailing && (
        <EmailDialog
          jobs={[{ id: job.id, label: `Job #${job.id}` }]}
          defaultJobId={job.id}
          contactId={job.contact.id}
          homeownerName={name}
          homeownerEmail={job.contact.email}
          initialSubject={`Your deposit for ${job.property.street}`}
          initialBody={message(emailing)}
          onClose={() => setEmailing(null)}
        />
      )}
      {turningOff && (
        <ConfirmDialog
          title="Turn off this deposit link?"
          message={`The ${fmtMoney(turningOff.amountCents)} link will stop working. Use this if it was a mistake or the homeowner paid another way.`}
          confirmLabel="Turn off"
          onCancel={() => setTurningOff(null)}
          onConfirm={() => void turnOff(turningOff)}
        />
      )}
    </section>
  );
}

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { fmtDateTime } from '../format';
import { Badge, Button, ConfirmDialog, Field, Spinner, inputClass, useToast } from './ui';

type Status = {
  mailbox: { connected: boolean; email: string | null; from: string | null; name: string | null; host: string | null; port: number | null; fromServer: boolean };
  templates: { id: number; name: string }[];
  stages: { stage: string; label: string; templateId: number | null; warranty: boolean }[];
  warrantyRoofSystem: string;
  roofSystems: string[];
  recent: { id: number; jobId: number; stage: string; stageLabel: string; status: 'pending' | 'sent' | 'skipped' | 'failed'; detail: string | null; sendAfter: string; where: string }[];
};

const TONE = { pending: 'amber', sent: 'green', skipped: 'slate', failed: 'red' } as const;
const WORD = { pending: 'Waiting', sent: 'Sent', skipped: 'Not sent', failed: 'Failed' } as const;

/** Settings → Email sending: the company mailbox, and an email for each stage. */
export function EmailSendingSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['email-sending'], queryFn: () => api.get<Status>('/api/settings/email-sending') });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [host, setHost] = useState('smtp.ionos.com');
  const [port, setPort] = useState('587');
  const [busy, setBusy] = useState(false);
  const [roof, setRoof] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const s = q.data;

  const save = (data: Status) => {
    qc.setQueryData(['email-sending'], data);
    void qc.invalidateQueries({ queryKey: ['bootstrap'] });
  };

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      save(await api.put<Status>('/api/settings/mailbox', { email, password, name, host, port: Number(port) }));
      setPassword('');
      toast('Mailbox connected. The CRM can now send emails.');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    try {
      save(await api.del<Status>('/api/settings/mailbox'));
      setConfirm(false);
      toast('Mailbox disconnected. Automatic emails stop.');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const attach = async (stage: string, warranty: boolean) => {
    // Ticks at once; the saved settings replace it when they come back.
    qc.setQueryData<Status>(['email-sending'], (old) => old && { ...old, stages: old.stages.map((x) => (x.stage === stage ? { ...x, warranty } : x)) });
    try {
      save(await api.put<Status>('/api/settings/stage-emails', { stage, warranty }));
      toast(warranty ? 'The warranty certificate will be attached' : 'The warranty certificate won\'t be attached');
    } catch (err) {
      void qc.invalidateQueries({ queryKey: ['email-sending'] });
      toast(errorText(err), 'error');
    }
  };
  const saveRoof = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      save(await api.put<Status>('/api/settings/warranty', { roofSystem: roof ?? '' }));
      setRoof(null);
      toast('Default roof system saved');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const pick = async (stage: string, templateId: string) => {
    try {
      save(await api.put<Status>('/api/settings/stage-emails', { stage, templateId: templateId ? Number(templateId) : null }));
      toast(templateId ? 'Automatic email turned on for this stage' : 'Automatic email turned off for this stage');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Email sending">
      <h2 className="mb-1 text-base font-semibold">Email sending</h2>
      <p className="mb-3 text-sm text-slate-500">Connect the company mailbox so the CRM can send emails itself: automatic emails when a job changes stage, and "Send from the CRM" for invoices and other emails.</p>
      {q.isLoading && <Spinner />}
      {s && (
        <div className="flex flex-col gap-4">
          {s.mailbox.connected ? (
            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="mailbox-status">
              <Badge tone="green">Connected</Badge>
              <span>Sending from {s.mailbox.from}</span>
              {!s.mailbox.fromServer && (
                <Button small variant="ghost" className="ml-auto text-red-700" onClick={() => setConfirm(true)}>
                  Disconnect
                </Button>
              )}
            </div>
          ) : (
            <form onSubmit={connect} className="flex flex-col gap-3 rounded-xl bg-slate-50 p-3" aria-label="Connect mailbox">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Send from (email address)">
                  {(id) => <input id={id} type="email" autoComplete="off" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@ncfarmerroofing.com" />}
                </Field>
                <Field label="Mailbox password">
                  {(id) => <input id={id} type="password" autoComplete="new-password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} />}
                </Field>
                <Field label="Name homeowners see (optional)">
                  {(id) => <input id={id} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="NC Farmer Roofing" />}
                </Field>
              </div>
              <p className="text-xs text-slate-500">The password you use to sign in to this mailbox at IONOS webmail. It&apos;s checked with IONOS first, kept on the CRM&apos;s server, and never shown again.</p>
              {advanced ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Mail server">{(id) => <input id={id} className={inputClass} value={host} onChange={(e) => setHost(e.target.value)} />}</Field>
                  <Field label="Port">{(id) => <input id={id} inputMode="numeric" className={inputClass} value={port} onChange={(e) => setPort(e.target.value)} />}</Field>
                </div>
              ) : (
                <button type="button" className="self-start text-xs font-medium text-brand-800 underline" onClick={() => setAdvanced(true)}>
                  Not IONOS? Change the mail server
                </button>
              )}
              <div className="flex justify-end">
                <Button type="submit" variant="primary" disabled={busy || !email || !password}>
                  {busy ? 'Checking…' : 'Connect mailbox'}
                </Button>
              </div>
            </form>
          )}

          <div>
            <h3 className="text-sm font-semibold">Automatic emails</h3>
            <p className="mb-2 text-sm text-slate-500">
              When a job moves into a stage, its homeowner gets the email you pick, signed by the job&apos;s rep (replies go to the rep). It waits 5 minutes first, so a job moved by mistake sends nothing. Each job gets each
              stage&apos;s email once. Edit the wording under <Link to="#email-templates" onClick={() => document.querySelector('[aria-label="Email templates"]')?.scrollIntoView()} className="underline">Email templates</Link>.
            </p>
            {!s.mailbox.connected && <p className="mb-2 text-sm font-medium text-amber-800">Connect the mailbox above first: nothing is sent until then.</p>}
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200" aria-label="Email for each stage">
              {s.stages.map((st) => (
                <li key={st.stage} className="flex flex-wrap items-center gap-2 p-2.5 text-sm">
                  <span className="min-w-[12rem] flex-1 font-medium">{st.label}</span>
                  <select aria-label={`Email when a job moves to ${st.label}`} className={`${inputClass} w-auto py-1.5`} value={st.templateId ?? ''} onChange={(e) => void pick(st.stage, e.target.value)}>
                    <option value="">No email</option>
                    {s.templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  {(st.templateId !== null || st.warranty) && (
                    <label className="flex basis-full items-center gap-2 text-xs text-slate-600 sm:justify-end">
                      <input type="checkbox" className="h-4 w-4" checked={st.warranty} onChange={(e) => void attach(st.stage, e.target.checked)} aria-label={`Attach the warranty certificate to the ${st.label} email`} />
                      Attach the warranty certificate (PDF, filled in for the job and signed)
                    </label>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <form onSubmit={saveRoof} aria-label="Warranty certificate">
            <h3 className="text-sm font-semibold">Warranty certificate</h3>
            <p className="mb-2 text-sm text-slate-500">
              Filled in for each job: the homeowner, the property, the day it reached Build complete, its roof system, the paid date, and signed Niko F and David M. Open it from a job&apos;s details. Jobs where nobody picked a roof system get this one:
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[16rem] flex-1">
                <Field label="Default roof system">
                  {(id) => (
                    <select id={id} className={inputClass} value={roof ?? s.warrantyRoofSystem} onChange={(e) => setRoof(e.target.value)}>
                      {s.roofSystems.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              </div>
              <Button type="submit" disabled={roof === null}>
                Save
              </Button>
            </div>
          </form>

          {s.recent.length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">Recent automatic emails</h3>
              <ul className="flex flex-col gap-1.5 text-sm" aria-label="Recent automatic emails">
                {s.recent.map((r) => (
                  <li key={r.id} data-testid="auto-email-row" className="flex flex-wrap items-center gap-2">
                    <Badge tone={TONE[r.status]}>{WORD[r.status]}</Badge>
                    <Link to={`/jobs/${r.jobId}`} className="font-medium hover:underline">
                      {r.where || `Job #${r.jobId}`}
                    </Link>
                    <span className="text-slate-500">
                      {r.stageLabel} · {fmtDateTime(r.sendAfter)}
                      {r.detail && r.status !== 'sent' ? ` · ${r.detail}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          title="Disconnect the mailbox?"
          message="Automatic emails stop, and Send from the CRM is turned off until a mailbox is connected again."
          confirmLabel="Disconnect"
          onCancel={() => setConfirm(false)}
          onConfirm={() => void disconnect()}
        />
      )}
    </section>
  );
}

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useSession } from '../session';
import { copyText } from '../share';
import { EMAIL_OPTIONS, VIA_LABELS, composeUrl, connectOutlookHref, isPhoneDevice, opensInTab, type EmailVia } from '../email';
import { Button, Field, Modal, cx, inputClass, useToast } from './ui';

export interface EmailTemplate {
  id: number;
  name: string;
  subject: string;
  body: string;
}

export function useEmailTemplates() {
  return useQuery({ queryKey: ['email-templates'], queryFn: () => api.get<EmailTemplate[]>('/api/email-templates'), staleTime: 30_000 });
}

type Via = Exclude<EmailVia, 'share'> | 'crm' | 'myoutlook';

/**
 * Write an email to a job's homeowner, starting from a template (filled in with their details)
 * or blank. Then send it from the CRM, open it ready to send in Outlook/Gmail/Mail, or copy it.
 */
export function EmailDialog({
  jobs,
  defaultJobId,
  contactId,
  homeownerName,
  homeownerEmail,
  onClose,
  initialSubject,
  initialBody,
}: {
  jobs: { id: number; label: string }[];
  defaultJobId: number;
  contactId: number;
  homeownerName: string;
  homeownerEmail: string | null;
  onClose: () => void;
  /** Start with this message (a deposit link, say) instead of a blank one. */
  initialSubject?: string;
  initialBody?: string;
}) {
  const { mailFrom, outlook } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const templates = useEmailTemplates();
  const phone = isPhoneDevice();
  const options = EMAIL_OPTIONS.filter((o) => !o.phoneOnly || phone);
  const remembered = localStorage.getItem('crm-email-via-message') as Via | null;
  const [via, setVia] = useState<Via>(
    // A connected Outlook comes first; otherwise the last choice on this device.
    outlook?.email
      ? 'myoutlook'
      : remembered && (remembered === 'crm' ? !!mailFrom : options.some((o) => o.via === remembered))
        ? remembered
        : mailFrom
          ? 'crm'
          : 'outlook365',
  );
  const [jobId, setJobId] = useState(defaultJobId);
  const [templateId, setTemplateId] = useState('');
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [to, setTo] = useState(homeownerEmail ?? '');
  const [subject, setSubject] = useState(initialSubject ?? '');
  const [body, setBody] = useState(initialBody ?? '');
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);

  const fill = async (id: string, forJob = jobId) => {
    setTemplateId(id);
    if (!id) {
      setTemplateName(null);
      setMissing([]);
      return;
    }
    try {
      const r = await api.post<{ to: string; subject: string; body: string; missing: string[]; templateName: string }>(`/api/jobs/${forJob}/email/fill`, { templateId: Number(id) });
      setSubject(r.subject);
      setBody(r.body);
      setMissing(r.missing);
      setTemplateName(r.templateName);
      if (r.to) setTo((cur) => cur || r.to);
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const logged = () => {
    void qc.invalidateQueries({ queryKey: ['emails', contactId] });
    onClose();
  };

  const send = async () => {
    localStorage.setItem('crm-email-via-message', via);
    setBusy(true);
    const tab = via !== 'crm' && via !== 'myoutlook' && opensInTab(via) ? window.open('about:blank', '_blank') : null;
    try {
      await api.post(`/api/jobs/${jobId}/email/send`, { to, subject, body, via, templateName });
      if (via === 'crm' || via === 'myoutlook') {
        toast(via === 'myoutlook' ? `Email sent to ${to} from your Outlook` : `Email sent to ${to}`);
        logged();
        return;
      }
      const url = composeUrl(via as Exclude<EmailVia, 'share'>, to, subject, body);
      if (tab) tab.location.href = url;
      else if (opensInTab(via as EmailVia)) {
        setFallbackUrl(url);
        return;
      } else window.location.href = url;
      toast(`Opened in ${VIA_LABELS[via]}. Check it and press Send there.`);
      logged();
    } catch (err) {
      tab?.close();
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = async (what: 'subject' | 'message') => {
    const ok = await copyText(what === 'subject' ? subject : body);
    if (!ok) return toast('Could not copy. Select the text and copy it instead.', 'error');
    toast(what === 'subject' ? 'Subject copied' : 'Message copied. Paste it into your email.');
    if (what === 'message') {
      await api.post(`/api/jobs/${jobId}/email/send`, { to, subject, body, via: 'copy', templateName }).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: ['emails', contactId] });
    }
  };

  const ready = !!to.trim() && !!subject.trim() && !!body.trim();
  const primaryLabel = via === 'crm' || via === 'myoutlook' ? 'Send' : `Open in ${VIA_LABELS[via]}`;

  return (
    <Modal
      wide
      title={`Email ${homeownerName}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !ready} onClick={() => void send()}>
            {primaryLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Template">
            {(id) => (
              <select id={id} className={inputClass} value={templateId} onChange={(e) => void fill(e.target.value)}>
                <option value="">Blank email</option>
                {templates.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {jobs.length > 1 && (
            <Field label="About which job" hint="Job details like the claim number come from this job.">
              {(id) => (
                <select
                  id={id}
                  className={inputClass}
                  value={jobId}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setJobId(next);
                    if (templateId) void fill(templateId, next);
                  }}
                >
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
        </div>
        <Field label="To" hint={to ? undefined : 'This homeowner has no email on file. Type it here.'}>
          {(id) => <input id={id} type="email" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} placeholder="homeowner@example.com" />}
        </Field>
        <Field label="Subject">{(id) => <input id={id} className={inputClass} value={subject} onChange={(e) => setSubject(e.target.value)} />}</Field>
        <Field label="Message">{(id) => <textarea id={id} rows={10} className={inputClass} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
        {missing.length > 0 && (
          <p role="status" className="rounded-lg bg-amber-50 p-2.5 text-amber-900">
            This job has nothing for: <strong>{missing.join(', ')}</strong>. Those spots are blank in the message; fill them in above, or add them on the job first.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button small disabled={!subject} onClick={() => void copy('subject')}>
            Copy subject
          </Button>
          <Button small disabled={!body} onClick={() => void copy('message')}>
            Copy message
          </Button>
        </div>
        <fieldset>
          <legend className="mb-1.5 font-medium text-slate-700">Send with</legend>
          <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Send with">
            {outlook && (
              <label className={cx('flex items-start gap-2 rounded-lg border p-2.5', via === 'myoutlook' ? 'border-brand-700 bg-brand-50' : 'border-slate-200', outlook.email ? 'cursor-pointer' : 'opacity-80')}>
                <input type="radio" name="email-via" className="mt-0.5" disabled={!outlook.email} checked={via === 'myoutlook'} onChange={() => setVia('myoutlook')} />
                <span>
                  <span className="font-medium">Send from my Outlook</span>
                  <span className="block text-xs text-slate-500">
                    {outlook.email ? (
                      `Sent right away from ${outlook.email}; a copy goes to your Outlook Sent Items`
                    ) : (
                      <>
                        Not connected yet.{' '}
                        <a href={connectOutlookHref()} className="font-medium text-brand-800 underline">
                          Connect Outlook
                        </a>{' '}
                        (you'll come back here)
                      </>
                    )}
                  </span>
                </span>
              </label>
            )}
            {mailFrom && (
              <label className={cx('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5', via === 'crm' ? 'border-brand-700 bg-brand-50' : 'border-slate-200')}>
                <input type="radio" name="email-via" className="mt-0.5" checked={via === 'crm'} onChange={() => setVia('crm')} />
                <span>
                  <span className="font-medium">Send from the CRM</span>
                  <span className="block text-xs text-slate-500">Sent right away from {mailFrom}; replies come back to you</span>
                </span>
              </label>
            )}
            {options.map((o) => (
              <label key={o.via} className={cx('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5', via === o.via ? 'border-brand-700 bg-brand-50' : 'border-slate-200')}>
                <input type="radio" name="email-via" className="mt-0.5" checked={via === o.via} onChange={() => setVia(o.via as Via)} />
                <span>
                  <span className="font-medium">{o.label}</span>
                  <span className="block text-xs text-slate-500">{o.hint}, with everything filled in</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {fallbackUrl && (
          <p role="alert">
            Your browser blocked the new tab.{' '}
            <a href={fallbackUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline" onClick={logged}>
              Open the email in {VIA_LABELS[via as EmailVia]}
            </a>
          </p>
        )}
      </div>
    </Modal>
  );
}

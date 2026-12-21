import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorText } from '../api';
import type { Invoice, JobDetail } from '../types';
import { INVOICE_ITEMS } from '../../../shared/constants';
import { fmtDate, fmtDateTime, fmtMoney } from '../format';
import { EMAIL_OPTIONS, VIA_LABELS, composeUrl, connectOutlookHref, isPhoneDevice, opensInTab, type EmailVia } from '../email';
import { Badge, Button, ConfirmDialog, ErrorBox, Field, Modal, Spinner, cx, inputClass, useToast } from '../components/ui';
import { useSession } from '../session';
import { useEmailTemplates } from '../components/EmailDialog';
import { PdfPreview } from '../components/DocPreview';
import { DepositsSection } from '../components/DepositsSection';
import { DownloadLink } from '../components/DownloadLink';

type Row = { id: number; key: string; title: string; description: string; amount: string; showDetails: boolean };
let rowId = 0;
const newRow = (): Row => ({ id: ++rowId, key: '', title: '', description: '', amount: '', showDetails: false });

/** "$12,500.50" or "12500.5" -> cents, or null when empty/invalid. */
function toCents(v: string): number | null {
  const n = Number(v.replace(/[$,\s]/g, ''));
  return v.trim() === '' || !Number.isFinite(n) || n < 0 ? null : Math.round(n * 100);
}
const dollars = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2).replace(/\.00$/, ''));

export function InvoicesTab({ job }: { job: JobDetail }) {
  const navigate = useNavigate();
  const toast = useToast();
  const list = useQuery({ queryKey: ['invoices', job.id], queryFn: () => api.get<Invoice[]>(`/api/jobs/${job.id}/invoices`) });
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      const inv = await api.post<Invoice>(`/api/jobs/${job.id}/invoices`);
      navigate(`/jobs/${job.id}/invoices/${inv.id}`);
    } catch (err) {
      toast(errorText(err), 'error');
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <DepositsSection job={job} />
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-slate-500">{list.data ? `${list.data.length} invoice${list.data.length === 1 ? '' : 's'}` : ''}</span>
        <Button variant="primary" disabled={busy} onClick={() => void create()}>
          + New invoice
        </Button>
      </div>
      {list.isLoading && <Spinner />}
      {list.error && <ErrorBox error={list.error} />}
      {list.data?.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No invoices yet.</p>}
      <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Invoices">
        {list.data?.map((inv) => (
          <li key={inv.id}>
            <Link to={`/jobs/${job.id}/invoices/${inv.id}`} data-testid="invoice-row" className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm hover:bg-slate-50">
              <span className="font-semibold">Invoice #{inv.number}</span>
              <span className="text-slate-500">{fmtDate(inv.issuedOn)}</span>
              {inv.sentAt ? <Badge tone="green">Sent {fmtDate(inv.sentAt)}</Badge> : <Badge>Draft</Badge>}
              {inv.finalKind === 'paid' && <Badge tone="green">Paid</Badge>}
              {inv.payments.some((p) => p.status === 'pending') && <Badge tone="amber">Payment processing</Badge>}
              <span className="ml-auto font-semibold">{fmtMoney(inv.totalCents)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

type SendVia = EmailVia | 'crm' | 'myoutlook';

function SendDialog({ invoice, job, save, onClose, onSent }: { invoice: Invoice; job: JobDetail; save: () => Promise<boolean>; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const { mailFrom, outlook } = useSession();
  const phone = isPhoneDevice();
  const canShare = typeof navigator.canShare === 'function';
  const options = EMAIL_OPTIONS.filter((o) => !o.phoneOnly || phone);
  const remembered = localStorage.getItem('crm-email-via') as SendVia | null;
  const [via, setVia] = useState<SendVia>(
    outlook?.email
      ? 'myoutlook'
      : remembered && (options.some((o) => o.via === remembered) || remembered === 'share' || (remembered === 'crm' && mailFrom))
        ? remembered
        : mailFrom
          ? 'crm'
          : 'outlook365',
  );
  const [to, setTo] = useState(invoice.sentTo ?? job.contact.email ?? '');
  const templates = useEmailTemplates();
  // Message: the standard invoice email, or a template (one with "invoice" in its name is picked first).
  const [templateId, setTemplateId] = useState<string | null>(null);
  const message = templateId ?? String(templates.data?.find((t) => /invoice/i.test(t.name))?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [pdf, setPdf] = useState<File | null>(null);
  const shareable = canShare && pdf && navigator.canShare({ files: [pdf] });

  // Fetched ahead so "Share PDF" can open the phone's share sheet straight from the tap.
  useEffect(() => {
    if (!canShare) return;
    void (async () => {
      if (!(await save())) return;
      const res = await fetch(`/api/invoices/${invoice.id}/pdf`, { credentials: 'same-origin' });
      if (res.ok) setPdf(new File([await res.blob()], `Invoice ${invoice.number}.pdf`, { type: 'application/pdf' }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async () => {
    localStorage.setItem('crm-email-via', via);
    setBusy(true);
    // Web mail opens in a new tab; the tab is opened right away so the browser doesn't block it.
    const tab = via !== 'crm' && via !== 'myoutlook' && opensInTab(via) ? window.open('about:blank', '_blank') : null;
    try {
      if (via === 'crm' || via === 'myoutlook') {
        if (!(await save())) return;
        await api.post(`/api/invoices/${invoice.id}/send`, { via, to, templateId: message || undefined });
        toast(`Invoice sent to ${to} with the PDF attached${via === 'myoutlook' ? ', from your Outlook' : ''}`);
        onSent();
        return;
      }
      if (via === 'share') {
        await navigator.share({ files: [pdf!], title: `Invoice #${invoice.number}` });
        await api.post(`/api/invoices/${invoice.id}/send`, { via, to, templateId: message || undefined });
        toast('Invoice shared');
        onSent();
        return;
      }
      if (!(await save())) {
        tab?.close();
        return;
      }
      const r = await api.post<{ email: { to: string; subject: string; body: string }; publicPath: string }>(`/api/invoices/${invoice.id}/send`, { via, to, templateId: message || undefined });
      const body = r.email.body.replace('{{LINK}}', `${window.location.origin}${r.publicPath}`); // the pay link is already filled in
      const url = composeUrl(via as Exclude<EmailVia, 'share'>, r.email.to, r.email.subject, body);
      if (tab) tab.location.href = url;
      else if (opensInTab(via as EmailVia)) {
        setFallbackUrl(url); // the browser blocked the new tab: offer a link instead
        return;
      } else window.location.href = url;
      toast(`Opened in ${VIA_LABELS[via]}. Check it and press Send there.`);
      onSent();
    } catch (err) {
      tab?.close();
      if ((err as DOMException)?.name === 'AbortError') return; // closed the share sheet
      toast(err instanceof ApiError || err instanceof TypeError ? errorText(err) : 'Could not open that. Try another option.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Send invoice #${invoice.number}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || (via !== 'share' && !to.trim()) || (via === 'share' && !shareable)} onClick={() => void send()}>
            {via === 'share' ? 'Share PDF' : via === 'crm' || via === 'myoutlook' ? 'Send' : `Open in ${VIA_LABELS[via]}`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {via !== 'share' && (
          <Field label="To" hint={job.contact.email ? undefined : 'This homeowner has no email on file. Type it here.'}>
            {(id) => <input id={id} type="email" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} placeholder="homeowner@example.com" />}
          </Field>
        )}
        {via !== 'share' && (
          <Field label="Message">
            {(id) => (
              <select id={id} className={inputClass} value={message} onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">Standard invoice message</option>
                {templates.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    Template: {t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <fieldset>
          <legend className="mb-1.5 font-medium text-slate-700">Send with</legend>
          <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Send with">
            {outlook && (
              <label className={cx('flex items-start gap-2 rounded-lg border p-2.5', via === 'myoutlook' ? 'border-brand-700 bg-brand-50' : 'border-slate-200', outlook.email ? 'cursor-pointer' : 'opacity-80')}>
                <input type="radio" name="via" className="mt-0.5" disabled={!outlook.email} checked={via === 'myoutlook'} onChange={() => setVia('myoutlook')} />
                <span>
                  <span className="font-medium">Send from my Outlook (PDF attached)</span>
                  <span className="block text-xs text-slate-500">
                    {outlook.email ? (
                      `Sent right away from ${outlook.email}; a copy goes to your Outlook Sent Items`
                    ) : (
                      <>
                        Not connected yet.{' '}
                        <a href={connectOutlookHref()} className="font-medium text-brand-800 underline">
                          Connect Outlook
                        </a>
                      </>
                    )}
                  </span>
                </span>
              </label>
            )}
            {mailFrom && (
              <label className={cx('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5', via === 'crm' ? 'border-brand-700 bg-brand-50' : 'border-slate-200')}>
                <input type="radio" name="via" className="mt-0.5" checked={via === 'crm'} onChange={() => setVia('crm')} />
                <span>
                  <span className="font-medium">Send from the CRM (PDF attached)</span>
                  <span className="block text-xs text-slate-500">Sent right away from {mailFrom}; replies come back to you</span>
                </span>
              </label>
            )}
            {options.map((o) => (
              <label key={o.via} className={cx('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5', via === o.via ? 'border-brand-700 bg-brand-50' : 'border-slate-200')}>
                <input type="radio" name="via" className="mt-0.5" checked={via === o.via} onChange={() => setVia(o.via)} />
                <span>
                  <span className="font-medium">{o.label}</span>
                  <span className="block text-xs text-slate-500">{o.hint}</span>
                </span>
              </label>
            ))}
            {canShare && (
              <label className={cx('flex cursor-pointer items-start gap-2 rounded-lg border p-2.5', via === 'share' ? 'border-brand-700 bg-brand-50' : 'border-slate-200')}>
                <input type="radio" name="via" className="mt-0.5" checked={via === 'share'} onChange={() => setVia('share')} />
                <span>
                  <span className="font-medium">Share PDF (attach it in Outlook, Gmail, Mail…)</span>
                  <span className="block text-xs text-slate-500">{shareable ? 'Opens the share sheet with the PDF attached' : 'Getting the PDF ready…'}</span>
                </span>
              </label>
            )}
          </div>
        </fieldset>
        {via !== 'share' && via !== 'crm' && via !== 'myoutlook' && (
          <p className="rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600">
            A new email opens with the subject and message filled in, including a link to the invoice PDF. Check it, then press Send there. To attach the PDF itself, use
            Download PDF and attach it, or Share PDF on a phone.
          </p>
        )}
        {fallbackUrl && (
          <p role="alert" className="text-sm">
            Your browser blocked the new tab.{' '}
            <a href={fallbackUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline" onClick={() => onSent()}>
              Open the email in {VIA_LABELS[via as EmailVia]}
            </a>
          </p>
        )}
      </div>
    </Modal>
  );
}

/** "Pay now" link for the homeowner (when Stripe is connected) and the online payments so far. */
function OnlinePayment({ invoice }: { invoice: Invoice }) {
  const toast = useToast();
  if (!invoice.payPath && !invoice.payments.length) return null;
  const link = invoice.payPath ? `${window.location.origin}${invoice.payPath}` : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!);
      toast('Pay link copied. Paste it in a text or email to the homeowner.');
    } catch {
      window.prompt('Copy this pay link:', link!);
    }
  };
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4" aria-label="Online payment">
      <h2 className="text-base font-semibold">Online payment</h2>
      {link && (
        <>
          <p className="text-sm text-slate-600">
            The homeowner can pay the {fmtMoney(invoice.amountDueCents)} due {invoice.payMethods === 'bank' ? 'by bank transfer' : 'by card or bank transfer'}. The link is in the invoice email; you can also text it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button small variant="primary" onClick={() => void copy()}>
              Copy pay link
            </Button>
            <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium">
              Open pay page
            </a>
          </div>
        </>
      )}
      {invoice.payments.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm" aria-label="Payments">
          {invoice.payments.map((p) => (
            <li key={p.id} data-testid="payment-row" className="flex flex-wrap items-center gap-2">
              <Badge tone={p.status === 'paid' ? 'green' : p.status === 'failed' ? 'red' : 'amber'}>
                {p.status === 'paid' ? 'Paid' : p.status === 'failed' ? 'Failed' : 'Processing'}
              </Badge>
              <span>
                {fmtMoney(p.amountCents)} by {p.methodLabel} · {fmtDateTime(p.paidAt ?? p.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function InvoicePage() {
  const { id, invoiceId } = useParams();
  const jobId = Number(id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const job = useQuery({ queryKey: ['job', jobId], queryFn: () => api.get<JobDetail>(`/api/jobs/${jobId}`) });
  const inv = useQuery({ queryKey: ['invoice', Number(invoiceId)], queryFn: () => api.get<Invoice>(`/api/invoices/${invoiceId}`) });

  const [issuedOn, setIssuedOn] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [deposit, setDeposit] = useState('');
  const [finalKind, setFinalKind] = useState<'due' | 'paid'>('due');
  const [finalAmount, setFinalAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [loadedId, setLoadedId] = useState<number | null>(null);
  const [savedJson, setSavedJson] = useState('');
  const [errors, setErrors] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | 'send' | 'delete'>(null);
  // Set to a fresh number each time, so the preview always shows the invoice as just saved.
  const [previewing, setPreviewing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = inv.data;
    if (!d || loadedId === d.id) return;
    setLoadedId(d.id);
    setIssuedOn(d.issuedOn);
    const r = d.items.map((it) => ({ id: ++rowId, key: it.key, title: it.title, description: it.description, amount: dollars(it.amountCents), showDetails: false }));
    setRows(r.length ? r : [newRow()]); // a new invoice starts with one empty line
    setDeposit(dollars(d.depositCents));
    setFinalKind(d.finalKind);
    setFinalAmount(d.finalIsAuto ? '' : dollars(d.finalCents));
    setNotes(d.notes ?? '');
  }, [inv.data, loadedId]);

  const filled = rows.filter((r) => r.key);
  const totalCents = filled.reduce((a, r) => a + (toCents(r.amount) ?? 0), 0);
  const depositCents = toCents(deposit);
  const autoFinal = Math.max(0, totalCents - (depositCents ?? 0));
  const body = useMemo(
    () => ({
      issuedOn,
      items: filled.map((r) => ({ key: r.key, title: r.title, description: r.description, amount: r.amount })),
      deposit,
      finalKind,
      finalAmount,
      notes,
    }),
    [issuedOn, filled, deposit, finalKind, finalAmount, notes],
  );
  const dirty = loadedId !== null && JSON.stringify(body) !== savedJson;
  useEffect(() => {
    if (loadedId !== null && savedJson === '') setSavedJson(JSON.stringify(body));
  }, [loadedId, body, savedJson]);

  const update = (rid: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === rid ? { ...r, ...patch } : r)));
  const choose = (rid: number, key: string) => {
    const item = INVOICE_ITEMS.find((i) => i.key === key);
    setRows((rs) =>
      rs.map((r) => {
        if (r.id !== rid) return r;
        const prev = INVOICE_ITEMS.find((i) => i.key === r.key);
        // Replace the wording only if it hasn't been changed by hand.
        const description = !r.description || r.description === prev?.description ? (item?.description ?? '') : r.description;
        return { ...r, key, title: item?.key === 'other' ? '' : (item?.title ?? ''), description, showDetails: key === 'other' };
      }),
    );
  };

  /** Saves if anything changed. Returns false (and says why) when it can't. */
  const save = async (quiet = false): Promise<boolean> => {
    setErrors(null);
    const missing = rows.find((r) => r.key && toCents(r.amount) === null);
    if (missing) {
      setErrors(`Enter a cost for "${missing.title || 'Other'}".`);
      return false;
    }
    const noTitle = rows.find((r) => r.key === 'other' && !r.title.trim());
    if (noTitle) {
      setErrors('Give the "Other" item a name.');
      return false;
    }
    if (!dirty) return true;
    setBusy(true);
    try {
      const saved = await api.put<Invoice>(`/api/invoices/${invoiceId}`, body);
      qc.setQueryData(['invoice', saved.id], saved);
      setSavedJson(JSON.stringify(body));
      await qc.invalidateQueries({ queryKey: ['invoices', jobId] });
      if (!quiet) toast('Invoice saved');
      return true;
    } catch (err) {
      setErrors(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (job.isLoading || inv.isLoading) return <Spinner />;
  if (job.error || !job.data) return <ErrorBox error={job.error} />;
  if (inv.error || !inv.data) return <ErrorBox error={inv.error} />;
  const j = job.data;
  const invoice = inv.data;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-auto text-xl font-semibold">Invoice #{invoice.number}</h1>
          {invoice.sentAt ? (
            <Badge tone="green">
              Sent {fmtDateTime(invoice.sentAt)} via {VIA_LABELS[invoice.sentVia as keyof typeof VIA_LABELS] ?? invoice.sentVia}
              {invoice.sentTo ? ` to ${invoice.sentTo}` : ''}
            </Badge>
          ) : (
            <Badge>Draft</Badge>
          )}
        </div>
        <p className="text-sm text-slate-600">
          {j.contact.firstName} {j.contact.lastName} · {j.property.address}
        </p>
      </div>

      <OnlinePayment invoice={invoice} />

      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4" aria-label="Invoice">
        <div className="sm:w-56">
          <Field label="Invoice date">{(fid) => <input id={fid} type="date" className={inputClass} value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} />}</Field>
        </div>

        <ol className="flex flex-col gap-3" aria-label="Items">
          {rows.map((r, i) => (
            <li key={r.id} data-testid="invoice-item" className="rounded-xl border border-slate-200 p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <Field label={`Item ${i + 1}`}>
                    {(fid) => (
                      <select id={fid} className={inputClass} value={r.key} onChange={(e) => choose(r.id, e.target.value)}>
                        <option value="">Choose an item…</option>
                        {INVOICE_ITEMS.map((it) => (
                          <option key={it.key} value={it.key}>
                            {it.title}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </div>
                <div className="sm:w-40">
                  <Field label="Cost ($)">
                    {(fid) => <input id={fid} inputMode="decimal" placeholder="0.00" className={inputClass} value={r.amount} onChange={(e) => update(r.id, { amount: e.target.value })} />}
                  </Field>
                </div>
                {rows.length > 1 && (
                  <Button small variant="ghost" aria-label={`Remove item ${i + 1}`} className="self-end text-red-700" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>
                    Remove
                  </Button>
                )}
              </div>
              {r.key === 'other' && (
                <div className="mt-2">
                  <Field label="Item name">{(fid) => <input id={fid} className={inputClass} value={r.title} onChange={(e) => update(r.id, { title: e.target.value })} placeholder="e.g. Skylight replacement" />}</Field>
                </div>
              )}
              {r.key && (
                <div className="mt-2">
                  {r.showDetails ? (
                    <Field label="Details (shown under the item)">
                      {(fid) => <textarea id={fid} rows={3} className={inputClass} value={r.description} onChange={(e) => update(r.id, { description: e.target.value })} />}
                    </Field>
                  ) : (
                    <div className="flex items-start gap-2 text-xs text-slate-500">
                      <p className="flex-1">{r.description || 'No details.'}</p>
                      <button type="button" className="shrink-0 font-medium text-brand-800 underline" onClick={() => update(r.id, { showDetails: true })}>
                        Edit details
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
        <Button className="self-start" onClick={() => setRows((rs) => [...rs, newRow()])}>
          + Add item
        </Button>

        <div className="ml-auto flex w-full max-w-sm flex-col gap-2 border-t border-slate-200 pt-3">
          <div className="flex items-baseline justify-between text-base font-semibold">
            <span>Total</span>
            <span data-testid="invoice-total">{fmtMoney(totalCents)}</span>
          </div>
          <Field label="Deposit Made ($)">
            {(fid) => <input id={fid} inputMode="decimal" placeholder="Optional" className={inputClass} value={deposit} onChange={(e) => setDeposit(e.target.value)} />}
          </Field>
          <div className="grid grid-cols-[1fr_9rem] items-end gap-2">
            <Field label="Final amount">
              {(fid) => (
                <select id={fid} className={inputClass} value={finalKind} onChange={(e) => setFinalKind(e.target.value as 'due' | 'paid')}>
                  <option value="due">Final Amount Due</option>
                  <option value="paid">Final Amount Paid</option>
                </select>
              )}
            </Field>
            <input
              aria-label="Final amount ($)"
              inputMode="decimal"
              className={inputClass}
              placeholder={dollars(autoFinal) || '0'}
              value={finalAmount}
              onChange={(e) => setFinalAmount(e.target.value)}
            />
          </div>
          <p className="text-xs text-slate-500" data-testid="final-hint">
            {finalAmount.trim() ? 'Typed in.' : `Worked out as the total minus the deposit: ${fmtMoney(autoFinal)}.`}
          </p>
        </div>

        <Field label="Notes (optional, printed at the bottom)">
          {(fid) => <textarea id={fid} rows={3} className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Payment due within 30 days. Checks payable to NC Farmer Roofing." />}
        </Field>

        {errors && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {errors}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-sm text-slate-500" data-testid="invoice-save-state">
            {dirty ? 'Unsaved changes' : 'Saved'}
          </span>
          <Button small variant="ghost" className="text-red-700" onClick={() => setDialog('delete')}>
            Delete
          </Button>
          <Button disabled={busy || !dirty} onClick={() => void save()}>
            Save
          </Button>
          <Button
            onClick={async () => {
              if (await save(true)) setPreviewing(Date.now());
            }}
          >
            Preview PDF
          </Button>
          {/* Saves unsaved changes first. On iPhone it opens the share sheet (Save to Files, Print…),
              so the app is never left on a bare PDF with no way back. */}
          <DownloadLink
            href={`/api/invoices/${invoice.id}/pdf?download=1`}
            testId="invoice-download"
            className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-50"
            before={dirty ? () => save(true) : undefined}
          >
            Download PDF
          </DownloadLink>
          <Button
            variant="primary"
            disabled={!filled.length}
            onClick={async () => {
              if (await save(true)) setDialog('send');
            }}
          >
            Send invoice
          </Button>
        </div>
      </section>

      {dialog === 'send' && (
        <SendDialog
          invoice={invoice}
          job={j}
          save={() => save(true)}
          onClose={() => setDialog(null)}
          onSent={() => {
            setDialog(null);
            void qc.invalidateQueries({ queryKey: ['invoice', invoice.id] });
            void qc.invalidateQueries({ queryKey: ['invoices', jobId] });
            void qc.invalidateQueries({ queryKey: ['documents', jobId] });
          }}
        />
      )}
      {previewing && (
        <PdfPreview
          title={`Invoice #${invoice.number}`}
          url={`/api/invoices/${invoice.id}/pdf?v=${previewing}`}
          downloadUrl={`/api/invoices/${invoice.id}/pdf?download=1`}
          onClose={() => setPreviewing(null)}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={`Delete invoice #${invoice.number}?`}
          message="The invoice is removed and its emailed link stops working. Copies already saved in Files stay."
          confirmLabel="Delete invoice"
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            try {
              await api.del(`/api/invoices/${invoice.id}`);
              await qc.invalidateQueries({ queryKey: ['invoices', jobId] });
              toast(`Invoice #${invoice.number} deleted`);
              navigate(`/jobs/${jobId}?tab=invoices`);
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
    </div>
  );
}

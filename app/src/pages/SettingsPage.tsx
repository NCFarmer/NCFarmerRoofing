import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useSettings } from '../hooks';
import { UsersAdmin } from '../components/UsersAdmin';
import { EmailTemplatesAdmin } from '../components/EmailTemplatesAdmin';
import { ReportsSection } from '../components/ReportsSection';
import { EmailSendingSection } from '../components/EmailSendingSection';
import { Badge, Button, ConfirmDialog, Field, Spinner, inputClass, useToast } from '../components/ui';

function CompanySection() {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [website, setWebsite] = useState('');
  const [logo, setLogo] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (settings.data) {
      setName(settings.data.companyName);
      setAddress(settings.data.companyAddress);
      setPhone(settings.data.companyPhone);
      setWebsite(settings.data.companyWebsite);
    }
  }, [settings.data]);

  useEffect(() => {
    if (!logo) return setLogoPreview(null);
    const url = URL.createObjectURL(logo);
    setLogoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [logo]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.put('/api/settings', { companyName: name, companyAddress: address, companyPhone: phone, companyWebsite: website });
      if (logo) {
        const form = new FormData();
        form.append('file', logo);
        await api.post('/api/settings/logo', form);
        setLogo(null);
        if (fileRef.current) fileRef.current.value = '';
      }
      await qc.invalidateQueries({ queryKey: ['settings'] });
      await qc.invalidateQueries({ queryKey: ['bootstrap'] });
      toast('Company details saved');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (settings.isLoading) return <Spinner />;
  const shownLogo = logoPreview ?? settings.data?.logoUrl;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Company">
      <h2 className="mb-1 text-base font-semibold">Company</h2>
      <p className="mb-3 text-sm text-slate-500">The logo replaces the company name at the top of the app and on the Home Screen icon. All of these appear on photo reports and invoices.</p>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Field label="Company name">{(id) => <input id={id} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Company address">{(id) => <input id={id} className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} />}</Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Company phone">{(id) => <input id={id} type="tel" className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
          <Field label="Company website">{(id) => <input id={id} className={inputClass} value={website} onChange={(e) => setWebsite(e.target.value)} />}</Field>
        </div>
        <Field label="Logo">
          {(id) => (
            <div className="flex items-center gap-3">
              {shownLogo && <img src={shownLogo} alt="Logo preview" data-testid="logo-preview" className="h-14 w-auto rounded border border-slate-200 bg-white p-1" />}
              <input id={id} ref={fileRef} type="file" accept="image/*" className="text-sm" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} />
            </div>
          )}
        </Field>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </section>
  );
}

interface PaymentStatus {
  connected: boolean;
  live: boolean;
  accountName: string;
  keyEnd: string | null;
  connectedAt: string | null;
  webhook: boolean;
  methods: 'bank' | 'bank_card';
}

/** Stripe for "Pay now" on invoices. The key is checked and kept on the server; it never comes back to the browser. */
function PaymentsSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useQuery({ queryKey: ['payment-settings'], queryFn: () => api.get<PaymentStatus>('/api/settings/payments') });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await api.put<PaymentStatus>('/api/settings/payments', { secretKey: key.trim() });
      qc.setQueryData(['payment-settings'], s);
      setKey('');
      toast(s.live ? 'Stripe connected. Homeowners can pay invoices online.' : 'Stripe connected in test mode. Payments are pretend until you use the live key.');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    try {
      qc.setQueryData(['payment-settings'], await api.del<PaymentStatus>('/api/settings/payments'));
      setConfirm(false);
      toast('Stripe disconnected. Pay links stop working.');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const setMethods = async (methods: 'bank' | 'bank_card') => {
    try {
      qc.setQueryData(['payment-settings'], await api.put<PaymentStatus>('/api/settings/payments/methods', { methods }));
      toast(methods === 'bank' ? 'Homeowners can now pay by bank transfer only.' : 'Homeowners can now pay by card or bank transfer.');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const s = status.data;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Online payments">
      <h2 className="mb-1 text-base font-semibold">Online payments (Stripe)</h2>
      <p className="mb-3 text-sm text-slate-500">
        Adds a Pay now link to invoices: homeowners pay on Stripe's secure page, the money goes to your bank account, and the invoice is marked paid by itself.
      </p>
      {status.isLoading && <Spinner />}
      {s?.connected && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm" data-testid="stripe-status">
          <Badge tone={s.live ? 'green' : 'amber'}>{s.live ? 'Connected: live' : 'Connected: test mode'}</Badge>
          <span>
            {s.accountName} · key ending {s.keyEnd}
          </span>
          <Button small variant="ghost" className="ml-auto text-red-700" onClick={() => setConfirm(true)}>
            Disconnect
          </Button>
        </div>
      )}
      {s?.connected && (
        <fieldset className="mb-3 flex flex-col gap-1.5 text-sm" aria-label="Homeowners can pay by">
          <legend className="mb-1 font-medium">Homeowners can pay by</legend>
          <label className="flex items-start gap-2">
            <input type="radio" name="pay-methods" className="mt-1" checked={s.methods === 'bank'} onChange={() => void setMethods('bank')} />
            <span>
              Bank transfer only <span className="text-slate-500">(Stripe fee 0.8%, $5 at most per payment)</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="pay-methods" className="mt-1" checked={s.methods === 'bank_card'} onChange={() => void setMethods('bank_card')} />
            <span>
              Bank transfer or card <span className="text-slate-500">(cards cost 2.9% + 30¢)</span>
            </span>
          </label>
        </fieldset>
      )}
      <form onSubmit={connect} className="flex flex-col gap-2">
        <Field label={s?.connected ? 'Replace with a different key' : 'Stripe secret key'}>
          {(id) => <input id={id} type="password" autoComplete="off" spellCheck={false} className={inputClass} value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk_live_… or sk_test_…" />}
        </Field>
        <p className="text-xs text-slate-500">
          In Stripe: Developers → API keys → Secret key → Reveal, then copy it here. Use the test key (sk_test_) first to try it with Stripe's test cards, then the live key.
        </p>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={busy || !key.trim()}>
            {busy ? 'Checking…' : 'Connect'}
          </Button>
        </div>
      </form>
      {confirm && (
        <ConfirmDialog
          title="Disconnect Stripe?"
          message="Pay links on invoices stop working until a key is connected again. Payments already made are not affected."
          confirmLabel="Disconnect"
          busy={busy}
          onConfirm={() => void disconnect()}
          onCancel={() => setConfirm(false)}
        />
      )}
    </section>
  );
}

export function SettingsPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Settings</h1>

      <UsersAdmin />

      <CompanySection />

      <PaymentsSection />

      <ReportsSection />

      <EmailSendingSection />

      <EmailTemplatesAdmin />

      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Import">
        <h2 className="mb-1 text-base font-semibold">Import</h2>
        <p className="mb-3 text-sm text-slate-500">Bring in people exported from Pipedrive (People → Export → CSV).</p>
        <Link to="/settings/import" className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-900">
          Import contacts (CSV)
        </Link>
      </section>
    </div>
  );
}

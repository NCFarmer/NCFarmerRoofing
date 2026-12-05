import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useSettings } from '../hooks';
import { UsersAdmin } from '../components/UsersAdmin';
import { EmailTemplatesAdmin } from '../components/EmailTemplatesAdmin';
import { Button, Field, Spinner, inputClass, useToast } from '../components/ui';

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

export function SettingsPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Settings</h1>

      <UsersAdmin />

      <CompanySection />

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

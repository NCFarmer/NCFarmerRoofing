import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { User } from '../types';
import { ROLES, ROLE_LABELS, type Role } from '../../../shared/constants';
import { useSettings, useUsers } from '../hooks';
import { Badge, Button, Field, Spinner, cx, inputClass, useToast, inputNarrow } from '../components/ui';

function UserRow({ u, onChanged }: { u: User; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(u.name);

  const patch = async (body: Partial<User>, msg: string) => {
    try {
      await api.patch(`/api/users/${u.id}`, body);
      await onChanged();
      toast(msg);
      return true;
    } catch (err) {
      toast(errorText(err), 'error');
      return false;
    }
  };

  return (
    <li data-testid="user-row" className={cx('flex flex-col gap-2 p-3 sm:flex-row sm:items-center', !u.active && 'bg-slate-50')}>
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await patch({ name }, 'Name saved')) setEditing(false);
            }}
          >
            <input aria-label={`New name for ${u.name}`} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <Button small type="submit" variant="primary" disabled={!name.trim()}>
              Save
            </Button>
            <Button
              small
              onClick={() => {
                setName(u.name);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <div className="flex items-center gap-2">
            <span className="font-medium">{u.name}</span>
            {!u.active && <Badge tone="amber">Deactivated</Badge>}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={`Role for ${u.name}`} className={cx(inputNarrow, 'w-auto py-1.5')} value={u.role} onChange={(e) => void patch({ role: e.target.value as Role }, 'Role changed')}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
        {!editing && (
          <Button small variant="ghost" onClick={() => setEditing(true)}>
            Rename
          </Button>
        )}
        {u.active ? (
          <Button small onClick={() => void patch({ active: false }, `${u.name} deactivated`)}>
            Deactivate
          </Button>
        ) : (
          <Button small onClick={() => void patch({ active: true }, `${u.name} reactivated`)}>
            Reactivate
          </Button>
        )}
      </div>
    </li>
  );
}

function CompanySection() {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [logo, setLogo] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (settings.data) {
      setName(settings.data.companyName);
      setAddress(settings.data.companyAddress);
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
      await api.put('/api/settings', { companyName: name, companyAddress: address });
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
      <p className="mb-3 text-sm text-slate-500">Shown at the top of photo reports.</p>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Field label="Company name">{(id) => <input id={id} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Company address">{(id) => <input id={id} className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} />}</Field>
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
  const qc = useQueryClient();
  const toast = useToast();
  const users = useUsers();
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('rep');

  const changed = async () => {
    await qc.invalidateQueries({ queryKey: ['users'] });
    await qc.invalidateQueries({ queryKey: ['users-active'] });
    await qc.invalidateQueries({ queryKey: ['assignable-users'] });
    await qc.invalidateQueries({ queryKey: ['bootstrap'] });
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/users', { name, role });
      setName('');
      await changed();
      toast('User added');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Settings</h1>

      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Users">
        <h2 className="mb-1 text-base font-semibold">Users</h2>
        <p className="mb-3 text-sm text-slate-500">Deactivated users leave the “Who's using this?” list but keep their history.</p>
        {users.isLoading && <Spinner />}
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
          {users.data?.map((u) => (
            <UserRow key={`${u.id}-${u.name}`} u={u} onChanged={changed} />
          ))}
        </ul>
        <form onSubmit={add} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Field label="New user name">{(id) => <input id={id} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          </div>
          <Field label="Role">
            {(id) => (
              <select id={id} className={inputClass} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            Add user
          </Button>
        </form>
      </section>

      <CompanySection />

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

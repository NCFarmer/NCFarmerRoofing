import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { ManagedUser } from '../types';
import { ROLES, ROLE_LABELS, type Role } from '../../../shared/constants';
import { useSession } from '../session';
import { copyText } from '../share';
import { Badge, Button, ConfirmDialog, Field, Modal, Spinner, cx, inputClass, inputNarrow, useToast } from './ui';

/** Shown once after creating an account or resetting a password. */
function TempPasswordDialog({ name, username, password, onClose }: { name: string; username: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal
      title={`Temporary password for ${name}`}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>Give these to {name.split(' ')[0]}. They'll choose their own password the first time they sign in. This is the only time the password is shown.</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-slate-50 p-3">
          <dt className="text-slate-500">Username</dt>
          <dd className="font-mono font-semibold" data-testid="temp-username">
            {username}
          </dd>
          <dt className="text-slate-500">Password</dt>
          <dd className="font-mono font-semibold" data-testid="temp-password">
            {password}
          </dd>
        </dl>
        <Button
          small
          className="self-start"
          onClick={async () => {
            setCopied(await copyText(`Username: ${username}\nTemporary password: ${password}`));
          }}
        >
          {copied ? 'Copied ✓' : 'Copy both'}
        </Button>
      </div>
    </Modal>
  );
}

function UserRow({ u, onChanged, onTemp }: { u: ManagedUser; onChanged: () => Promise<void>; onTemp: (t: { name: string; username: string; password: string }) => void }) {
  const { user: me } = useSession();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: u.name, username: u.username ?? '', email: u.email ?? '' });
  const [confirm, setConfirm] = useState<null | 'reset' | 'signout' | 'deactivate'>(null);

  const patch = async (body: Record<string, unknown>, msg: string) => {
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

  const status = !u.active ? (
    <Badge tone="amber">Deactivated</Badge>
  ) : u.locked ? (
    <Badge tone="red">Locked (wrong passwords)</Badge>
  ) : !u.hasPassword ? (
    <Badge tone="amber">No password yet</Badge>
  ) : u.mustChangePassword ? (
    <Badge tone="blue">Temporary password</Badge>
  ) : null;

  return (
    <li data-testid="user-row" className={cx('flex flex-col gap-2 p-3', !u.active && 'bg-slate-50')}>
      {editing ? (
        <form
          className="grid grid-cols-1 gap-2 sm:grid-cols-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await patch({ name: form.name, username: form.username, email: form.email }, 'Saved')) setEditing(false);
          }}
        >
          <Field label="Name">{(id) => <input id={id} className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Username">
            {(id) => <input id={id} className={inputClass} value={form.username} autoCapitalize="none" onChange={(e) => setForm({ ...form, username: e.target.value })} />}
          </Field>
          <Field label="Email">{(id) => <input id={id} type="email" className={inputClass} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
          <div className="flex justify-end gap-2 sm:col-span-3">
            <Button
              small
              onClick={() => {
                setForm({ name: u.name, username: u.username ?? '', email: u.email ?? '' });
                setEditing(false);
              }}
            >
              Cancel
            </Button>
            <Button small type="submit" variant="primary" disabled={!form.name.trim() || !form.username.trim()}>
              Save
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">{u.name}</span>
          {u.id === me.id && <span className="text-xs text-slate-500">(you)</span>}
          {status}
          <span className="text-sm text-slate-500">
            <span className="font-mono">{u.username}</span>
            {u.email ? ` · ${u.email}` : ''}
          </span>
          <span className="text-xs text-slate-400 sm:ml-auto">
            Signed in on {u.devices} device{u.devices === 1 ? '' : 's'}
          </span>
        </div>
      )}
      {!editing && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`Role for ${u.name}`} className={cx(inputNarrow, 'w-auto py-1.5')} value={u.role} onChange={(e) => void patch({ role: e.target.value as Role }, 'Role changed')}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <Button small variant="ghost" onClick={() => setEditing(true)}>
            Edit
          </Button>
          {u.active && (
            <Button small onClick={() => setConfirm('reset')}>
              Reset password
            </Button>
          )}
          {u.active && u.devices > 0 && (
            <Button small onClick={() => setConfirm('signout')}>
              Sign out everywhere
            </Button>
          )}
          {u.active ? (
            u.id !== me.id && (
              <Button small onClick={() => setConfirm('deactivate')}>
                Deactivate
              </Button>
            )
          ) : (
            <Button small onClick={() => void patch({ active: true }, `${u.name} reactivated`)}>
              Reactivate
            </Button>
          )}
        </div>
      )}
      {confirm === 'reset' && (
        <ConfirmDialog
          tone="primary"
          title={`Reset ${u.name}'s password?`}
          message={`${u.name} gets a new temporary password and is signed out on every device. Their old password stops working.`}
          confirmLabel="Reset password"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            try {
              const r = await api.post<{ temporaryPassword: string }>(`/api/users/${u.id}/reset-password`);
              await onChanged();
              onTemp({ name: u.name, username: u.username ?? '', password: r.temporaryPassword });
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
      {confirm === 'signout' && (
        <ConfirmDialog
          tone="primary"
          title={`Sign ${u.name} out everywhere?`}
          message={`Every phone and computer ${u.name} is signed in on will need the password again. Use this for a lost phone.${u.id === me.id ? ' This device stays signed in.' : ''}`}
          confirmLabel="Sign out everywhere"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            try {
              const r = await api.post<{ signedOut: number }>(`/api/users/${u.id}/sign-out-everywhere`);
              await onChanged();
              toast(`Signed out on ${r.signedOut} device${r.signedOut === 1 ? '' : 's'}`);
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
      {confirm === 'deactivate' && (
        <ConfirmDialog
          title={`Deactivate ${u.name}?`}
          message={`${u.name} is signed out everywhere at once and can't sign in again. Their history, photos and leads stay. You can reactivate them later.`}
          confirmLabel="Deactivate"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            await patch({ active: false }, `${u.name} deactivated and signed out`);
          }}
        />
      )}
    </li>
  );
}

export function UsersAdmin() {
  const qc = useQueryClient();
  const toast = useToast();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<ManagedUser[]>('/api/users') });
  const [form, setForm] = useState({ name: '', role: 'rep' as Role, username: '', email: '' });
  const [temp, setTemp] = useState<{ name: string; username: string; password: string } | null>(null);

  const changed = async () => {
    await qc.invalidateQueries({ queryKey: ['users'] });
    await qc.invalidateQueries({ queryKey: ['assignable-users'] });
    await qc.invalidateQueries({ queryKey: ['bootstrap'] });
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.post<{ name: string; username: string; temporaryPassword: string }>('/api/users', {
        name: form.name,
        role: form.role,
        username: form.username || undefined,
        email: form.email || undefined,
      });
      setForm({ name: '', role: 'rep', username: '', email: '' });
      await changed();
      setTemp({ name: r.name, username: r.username, password: r.temporaryPassword });
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Users">
      <h2 className="mb-1 text-base font-semibold">Users</h2>
      <p className="mb-3 text-sm text-slate-500">
        Everyone signs in with their username (or email) and password. Two people can share an email; they then sign in with their usernames. Deactivated users can't sign in but
        keep their history.
      </p>
      {users.isLoading && <Spinner />}
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
        {users.data?.map((u) => (
          <UserRow key={`${u.id}-${u.name}-${u.username}-${u.email}`} u={u} onChanged={changed} onTemp={setTemp} />
        ))}
      </ul>
      <form onSubmit={add} className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5 lg:items-end" aria-label="Add user">
        <Field label="New user name">{(id) => <input id={id} className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Role">
          {(id) => (
            <select id={id} className={inputClass} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Username (optional)">
          {(id) => (
            <input id={id} className={inputClass} placeholder="from first name" autoCapitalize="none" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          )}
        </Field>
        <Field label="Email (optional)">{(id) => <input id={id} type="email" className={inputClass} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
        <Button type="submit" variant="primary" disabled={!form.name.trim()}>
          Add user
        </Button>
      </form>
      {temp && <TempPasswordDialog {...temp} onClose={() => setTemp(null)} />}
    </section>
  );
}

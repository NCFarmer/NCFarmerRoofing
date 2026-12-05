import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { SelfUser } from '../types';
import { Button, Field, Modal, inputClass, useToast } from './ui';
import { useUploadQueue } from './OfflineBadge';
import { turnOffPush } from '../push';
import { useSession } from '../session';
import { connectOutlookHref } from '../email';

/** Forget everything cached for the person who was signed in. */
export async function resetCaches(qc: ReturnType<typeof useQueryClient>) {
  navigator.serviceWorker?.controller?.postMessage('clear-data');
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'bootstrap' });
  await qc.refetchQueries({ queryKey: ['bootstrap'] });
}

function PasswordInput({ id, value, onChange, autoComplete, show }: { id: string; value: string; onChange: (v: string) => void; autoComplete: string; show: boolean }) {
  return <input id={id} type={show ? 'text' : 'password'} className={inputClass} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} />;
}

export function LoginPage({ companyName, logoUrl }: { companyName: string; logoUrl: string | null }) {
  const qc = useQueryClient();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/login', { login, password });
      await resetCaches(qc);
    } catch (err) {
      setError(errorText(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-brand-900 px-4 py-10">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl" aria-label="Sign in">
        {logoUrl ? (
          <>
            <img src={logoUrl} alt={companyName} data-testid="login-logo" className="mx-auto mb-4 max-h-28 w-auto max-w-[16rem]" />
            <h1 className="sr-only">{companyName}</h1>
          </>
        ) : (
          <h1 className="mb-1 text-xl font-semibold">{companyName}</h1>
        )}
        <p className="mb-4 text-sm text-slate-600">Sign in. This device stays signed in until you sign out.</p>
        <div className="flex flex-col gap-3">
          <Field label="Username or email">
            {(id) => (
              <input
                id={id}
                className={inputClass}
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
              />
            )}
          </Field>
          <Field label="Password">{(id) => <PasswordInput id={id} value={password} onChange={setPassword} autoComplete="current-password" show={show} />}</Field>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password
          </label>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="mt-4 w-full" disabled={busy || !login.trim() || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <p className="mt-4 text-xs text-slate-500">Forgot your password? Ask Nicholas or David (an owner) to reset it.</p>
      </form>
    </div>
  );
}

/** Pick a new password. Used on its own after a temporary password, or from the account menu. */
export function ChangePasswordForm({ user, onDone, onCancel }: { user: SelfUser; onDone: () => void; onCancel?: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next !== again) return setError('The two new passwords don’t match.');
    setBusy(true);
    try {
      await api.post('/api/account/password', { currentPassword: current, newPassword: next });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label="Change password">
      <input type="text" name="username" autoComplete="username" value={user.username ?? ''} readOnly hidden />
      <Field label={user.mustChangePassword ? 'Temporary password' : 'Current password'}>
        {(id) => <PasswordInput id={id} value={current} onChange={setCurrent} autoComplete="current-password" show={show} />}
      </Field>
      <Field label="New password" hint="At least 8 characters. A short phrase is easy to remember and hard to guess.">
        {(id) => <PasswordInput id={id} value={next} onChange={setNext} autoComplete="new-password" show={show} />}
      </Field>
      <Field label="New password again">{(id) => <PasswordInput id={id} value={again} onChange={setAgain} autoComplete="new-password" show={show} />}</Field>
      <label className="flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show passwords
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button type="submit" variant="primary" disabled={busy || !current || !next || !again}>
          Save new password
        </Button>
      </div>
    </form>
  );
}

export function ChooseOwnPassword({ user }: { user: SelfUser }) {
  const qc = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="flex min-h-dvh items-center justify-center bg-brand-900 px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h1 className="mb-1 text-xl font-semibold">Welcome, {user.name.split(' ')[0]}</h1>
        <p className="mb-4 text-sm text-slate-600">
          You signed in with a temporary password. Choose your own to continue. Your username is <strong>{user.username}</strong>.
        </p>
        <ChangePasswordForm user={user} onDone={() => void qc.refetchQueries({ queryKey: ['bootstrap'] })} />
        <button
          type="button"
          disabled={signingOut}
          className="mt-4 text-sm text-slate-500 underline"
          onClick={async () => {
            setSigningOut(true);
            await api.post('/api/logout').catch(() => undefined);
            await resetCaches(qc);
          }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

/** Opened from your name in the header. */
export function AccountMenu({ user, onClose }: { user: SelfUser; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const queue = useUploadQueue();
  const [view, setView] = useState<'menu' | 'password'>('menu');
  const [error, setError] = useState<string | null>(null);
  const waiting = queue.items.length;
  const { outlook } = useSession();

  const signOut = async () => {
    // Photos waiting to upload are stamped with this person's name, so they must go first.
    if (waiting) {
      setError(`${waiting} photo${waiting === 1 ? ' is' : 's are'} still waiting to upload. Wait until ${waiting === 1 ? 'it has' : 'they have'} gone (tap the upload badge to retry), then sign out.`);
      return;
    }
    await turnOffPush().catch(() => undefined); // this device stops getting this person's notifications
    await api.post('/api/logout').catch(() => undefined);
    onClose();
    await resetCaches(qc);
  };

  return (
    <Modal title={view === 'menu' ? user.name : 'Change password'} onClose={onClose}>
      {view === 'menu' ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-slate-600">
            Signed in as <strong>{user.username}</strong>
            {user.email ? ` (${user.email})` : ''}.
          </p>
          {outlook && (
            <div className="rounded-lg border border-slate-200 p-3" data-testid="outlook-status">
              {outlook.email ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex-1 text-sm">
                    Outlook: sending as <strong>{outlook.email}</strong>
                  </p>
                  <Button
                    small
                    onClick={async () => {
                      await api.post('/api/microsoft/disconnect').catch(() => undefined);
                      await qc.refetchQueries({ queryKey: ['bootstrap'] });
                      toast('Outlook disconnected');
                    }}
                  >
                    Disconnect
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="text-sm text-slate-600">Connect your Outlook to send emails and invoices from it, right from the CRM.</p>
                  <a href={connectOutlookHref()} className="inline-flex items-center justify-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white">
                    Connect Outlook
                  </a>
                </div>
              )}
            </div>
          )}
          <Button onClick={() => setView('password')}>Change password</Button>
          <Button
            onClick={async () => {
              try {
                const r = await api.post<{ signedOut: number }>('/api/account/sign-out-others');
                toast(r.signedOut ? `Signed out on ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}` : 'No other devices were signed in');
              } catch (err) {
                toast(errorText(err), 'error');
              }
            }}
          >
            Sign out on my other devices
          </Button>
          <Button variant="primary" onClick={() => void signOut()}>
            Sign out
          </Button>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
        </div>
      ) : (
        <ChangePasswordForm
          user={user}
          onCancel={() => setView('menu')}
          onDone={() => {
            toast('Password changed. Other devices were signed out.');
            onClose();
          }}
        />
      )}
    </Modal>
  );
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorText } from '../api';
import type { User } from '../types';
import { ROLE_LABELS } from '../../../shared/constants';
import { Spinner } from './ui';

export function UserPicker({ current, onClose }: { current: User | null; onClose?: () => void }) {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users-active'], queryFn: () => api.get<User[]>('/api/users/active') });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = async (u: User) => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/session', { userId: u.id });
      navigator.serviceWorker?.controller?.postMessage('clear-data');
      // Everything cached belongs to the previous user.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'bootstrap' });
      await qc.refetchQueries({ queryKey: ['bootstrap'] });
      onClose?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center overflow-y-auto bg-brand-900 px-4 py-10 text-white" role="dialog" aria-modal="true" aria-labelledby="picker-title">
      <div className="w-full max-w-sm">
        <img src="/icon.svg" alt="" className="mx-auto mb-4 h-14 w-14 rounded-2xl" />
        <h1 id="picker-title" className="mb-1 text-center text-2xl font-semibold">
          Who's using this?
        </h1>
        <p className="mb-6 text-center text-sm text-brand-100">Tap your name. You can switch any time from the top bar.</p>
        {users.isLoading && <Spinner />}
        {users.error && <p className="text-center text-red-200">{errorText(users.error)}</p>}
        <ul className="flex flex-col gap-2">
          {users.data?.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => choose(u)}
                className="flex w-full items-center justify-between rounded-xl bg-white px-4 py-3.5 text-left text-slate-900 shadow hover:bg-brand-50 disabled:opacity-60"
              >
                <span className="text-base font-semibold">{u.name}</span>
                <span className="text-sm text-slate-500">
                  {ROLE_LABELS[u.role]}
                  {current?.id === u.id ? ' · current' : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="mt-4 text-center text-red-200">
            {error}
          </p>
        )}
        {onClose && current && (
          <button type="button" onClick={onClose} className="mx-auto mt-6 block rounded-lg px-4 py-2 text-sm text-brand-100 underline">
            Keep using {current.name}
          </button>
        )}
      </div>
    </div>
  );
}

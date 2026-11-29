import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorText } from '../api';
import { Button, inputClass } from './ui';

export function SitePassword() {
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/site-login', { password });
      await qc.refetchQueries({ queryKey: ['bootstrap'] });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-brand-900 px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h1 className="mb-1 text-xl font-semibold">NC Farmer Roofing CRM</h1>
        <p className="mb-4 text-sm text-slate-600">Enter the company password. This device will remember it.</p>
        <label htmlFor="site-password" className="mb-1 block text-sm font-medium">
          Password
        </label>
        <input id="site-password" type="password" autoComplete="current-password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        {error && (
          <p role="alert" className="mt-2 text-sm text-red-600">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="mt-4 w-full" disabled={busy || !password}>
          Continue
        </Button>
      </form>
    </div>
  );
}

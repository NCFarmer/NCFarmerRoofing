import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { Reminders } from '../types';
import { useSession } from '../session';
import { fmtDateTime } from '../format';
import { pushState, turnOffPush, turnOnPush, type PushState } from '../push';
import { NoteBody, useMentionable } from '../components/NotesTab';
import { Badge, Button, ErrorBox, Spinner, cx, useToast } from '../components/ui';

/** Reminders for the bell: checked every 30 seconds and whenever the app comes back to the front. */
export function useReminders() {
  return useQuery({ queryKey: ['reminders'], queryFn: () => api.get<Reminders>('/api/reminders'), refetchInterval: 30_000, refetchOnWindowFocus: 'always', staleTime: 0 });
}

/** The bell in the header, with how many things need attention. New items pop up while the app is open. */
export function ReminderBell() {
  const { user } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const r = useReminders();
  const count = (r.data?.tasks.length ?? 0) + (r.data?.unreadUpdates ?? 0);
  const seen = useRef<Set<number> | null>(null);

  useEffect(() => {
    if (!r.data) return;
    const key = `crm-seen-updates-${user.id}`;
    if (!seen.current) seen.current = new Set(JSON.parse(localStorage.getItem(key) ?? '[]') as number[]);
    const first = localStorage.getItem(key) === null;
    for (const u of r.data.updates) {
      if (u.read || seen.current.has(u.id)) continue;
      seen.current.add(u.id);
      // On a device's first visit, existing items just show in Reminders without popping up.
      if (!first) toast(u.kind === 'mention' ? `${u.byName} mentioned you on ${u.homeownerName}` : `${u.byName} completed your task on ${u.homeownerName}`);
    }
    localStorage.setItem(key, JSON.stringify([...seen.current].slice(-200)));
  }, [r.data, user.id, toast]);

  return (
    <button
      type="button"
      onClick={() => navigate('/reminders')}
      aria-label={count ? `Reminders: ${count} need attention` : 'Reminders'}
      data-testid="reminder-bell"
      className="relative rounded-full p-1.5 text-slate-600 hover:bg-slate-100"
    >
      <svg aria-hidden viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {count > 0 && (
        <span data-testid="reminder-count" className="absolute -right-0.5 -top-0.5 min-w-5 rounded-full bg-red-600 px-1 text-center text-[11px] font-bold leading-5 text-white">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}

function PushPanel() {
  const toast = useToast();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void pushState().then(setState);
  }, []);
  if (!state || state === 'unsupported') return null;
  return (
    <section aria-label="Phone notifications" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
      <h2 className="mb-1 text-base font-semibold">Phone notifications</h2>
      {state === 'install-first' && (
        <p className="text-slate-600">
          On iPhone, first add this app to your Home Screen: tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. Open it from there and come back here to turn notifications on.
        </p>
      )}
      {state === 'blocked' && <p className="text-slate-600">Notifications are blocked for this app. Turn them on in your phone's or browser's settings for this site, then come back.</p>}
      {state === 'off' && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-slate-600">Get a pop-up on this device when someone @mentions you or completes your task.</p>
          <Button
            variant="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const s = await turnOnPush();
                setState(s);
                toast(s === 'on' ? 'Notifications are on for this device' : 'Notifications were not allowed', s === 'on' ? 'ok' : 'error');
              } catch (err) {
                toast(errorText(err), 'error');
              } finally {
                setBusy(false);
              }
            }}
          >
            Turn on notifications
          </Button>
        </div>
      )}
      {state === 'on' && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-slate-600" data-testid="push-on">
            ✓ Notifications are on for this device.
          </p>
          <Button
            small
            onClick={async () => {
              await turnOffPush();
              setState('off');
            }}
          >
            Turn off
          </Button>
        </div>
      )}
    </section>
  );
}

export function RemindersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const r = useReminders();
  const people = useMentionable();
  const usernames = useMemo(() => new Set((people.data ?? []).map((p) => p.username)), [people.data]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['reminders'] });
  const complete = async (id: number) => {
    try {
      await api.post(`/api/tasks/${id}/complete`);
      await refresh();
      await qc.invalidateQueries({ queryKey: ['notes'] });
      toast('Marked complete. The person who wrote the note has been told.');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const read = async (id: number) => {
    await api.post(`/api/notifications/${id}/read`).catch(() => undefined);
    await refresh();
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Reminders</h1>
      <PushPanel />
      {r.isLoading && <Spinner />}
      {r.error && <ErrorBox error={r.error} />}
      {r.data && (
        <>
          <section aria-label="Your tasks">
            <h2 className="mb-2 text-base font-semibold">
              Your tasks <span className="text-sm font-normal text-slate-500">({r.data.tasks.length})</span>
            </h2>
            {r.data.tasks.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">Nothing to do. When someone @mentions you in a note, it shows up here.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {r.data.tasks.map((t) => (
                  <li key={t.id} data-testid="reminder-task" className="rounded-2xl border border-amber-200 bg-white p-3">
                    <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs text-slate-500">
                      <Link to={`/jobs/${t.jobId}?tab=notes&note=${t.noteId}`} className="font-semibold text-brand-800 underline">
                        {t.homeownerName} · {t.street}
                      </Link>
                      <span>
                        {t.self ? 'Your own note' : `From ${t.authorName}`} · {fmtDateTime(t.createdAt)}
                      </span>
                    </div>
                    <NoteBody body={t.noteBody} usernames={usernames} />
                    <div className="mt-2 flex justify-end">
                      <Button small variant="primary" onClick={() => void complete(t.id)}>
                        Mark complete
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Updates">
            <div className="mb-2 flex items-center gap-2">
              <h2 className="mr-auto text-base font-semibold">Updates</h2>
              {r.data.updates.some((u) => !u.read) && (
                <Button
                  small
                  variant="ghost"
                  onClick={async () => {
                    await api.post('/api/notifications/read-all').catch(() => undefined);
                    await refresh();
                  }}
                >
                  Mark all read
                </Button>
              )}
            </div>
            {r.data.updates.length === 0 ? (
              <p className="text-sm text-slate-500">No updates in the last two weeks.</p>
            ) : (
              <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
                {r.data.updates.map((u) => (
                  <li key={u.id} data-testid="reminder-update" data-read={u.read} className={cx('flex items-start gap-3 p-3 text-sm', !u.read && 'bg-brand-50')}>
                    <div className="min-w-0 flex-1">
                      <div>
                        {u.kind === 'task_done' ? <Badge tone="green">Completed</Badge> : <Badge tone="blue">Mentioned you</Badge>}{' '}
                        <strong>{u.byName}</strong> {u.kind === 'task_done' ? 'completed your task on' : 'mentioned you on'}{' '}
                        <Link to={`/jobs/${u.jobId}?tab=notes&note=${u.noteId}`} className="font-medium text-brand-800 underline" onClick={() => !u.read && void read(u.id)}>
                          {u.homeownerName} · {u.street}
                        </Link>
                      </div>
                      <p className="mt-0.5 truncate text-slate-500">“{u.noteSnippet}”</p>
                      <p className="text-xs text-slate-400">{fmtDateTime(u.createdAt)}</p>
                    </div>
                    {!u.read && (
                      <Button small variant="ghost" onClick={() => void read(u.id)}>
                        Mark read
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

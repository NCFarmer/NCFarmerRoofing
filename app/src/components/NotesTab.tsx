import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { JobDetail, Mentionable, Note } from '../types';
import { useSession } from '../session';
import { fmtDateTime } from '../format';
import { Button, ConfirmDialog, ErrorBox, Spinner, cx, inputClass, useToast } from './ui';

export function useMentionable() {
  return useQuery({ queryKey: ['mentionable'], queryFn: () => api.get<Mentionable[]>('/api/mentionable'), staleTime: 60_000 });
}

/** Note text with each @username that is a real person highlighted. */
export function NoteBody({ body, usernames }: { body: string; usernames: Set<string> }) {
  const parts = body.split(/((?:^|[^A-Za-z0-9._-])@[A-Za-z0-9][A-Za-z0-9._-]{1,39})/g);
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-slate-800">
      {parts.map((part, i) => {
        const m = part.match(/^([^@]?)@([A-Za-z0-9][A-Za-z0-9._-]{1,39})$/);
        const name = m?.[2].toLowerCase().replace(/[._-]+$/, '');
        if (!m || !name || !usernames.has(name)) return <Fragment key={i}>{part}</Fragment>;
        const trailing = m[2].slice(name.length);
        return (
          <Fragment key={i}>
            {m[1]}
            <span className="rounded bg-brand-100 px-1 font-medium text-brand-900">@{name}</span>
            {trailing}
          </Fragment>
        );
      })}
    </p>
  );
}

/** Text box that suggests people when you type @. */
export function MentionTextarea({ value, onChange, people, label, placeholder }: { value: string; onChange: (v: string) => void; people: Mentionable[]; label: string; placeholder?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null);
  const [active, setActive] = useState(0);

  const matches = useMemo(() => {
    if (!query) return [];
    const q = query.text.toLowerCase();
    return people.filter((p) => p.username.startsWith(q) || p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q))).slice(0, 6);
  }, [query, people]);

  const detect = (text: string, caret: number) => {
    const m = text.slice(0, caret).match(/(^|[^A-Za-z0-9._-])@([A-Za-z0-9._-]{0,40})$/);
    setQuery(m ? { start: caret - m[2].length - 1, text: m[2] } : null);
    setActive(0);
  };

  const pick = (p: Mentionable) => {
    if (!query) return;
    const el = ref.current!;
    const caret = el.selectionStart;
    const next = `${value.slice(0, query.start)}@${p.username} ${value.slice(caret)}`;
    onChange(next);
    setQuery(null);
    const pos = query.start + p.username.length + 2;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const open = !!query && matches.length > 0;
  return (
    <div className="relative">
      <textarea
        ref={ref}
        aria-label={label}
        rows={3}
        placeholder={placeholder}
        className={inputClass}
        value={value}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls="mention-list"
        onChange={(e) => {
          onChange(e.target.value);
          detect(e.target.value, e.target.selectionStart);
        }}
        onClick={(e) => detect(value, e.currentTarget.selectionStart)}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => (a + 1) % matches.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (a - 1 + matches.length) % matches.length);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            pick(matches[active]);
          } else if (e.key === 'Escape') setQuery(null);
        }}
      />
      {open && (
        <ul id="mention-list" role="listbox" aria-label="People" className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
          {matches.map((p, i) => (
            <li
              key={p.id}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(p)}
              className={cx('flex cursor-pointer items-baseline gap-2 px-3 py-2 text-sm', i === active ? 'bg-brand-50' : 'hover:bg-slate-50')}
            >
              <span className="font-medium">{p.name}</span>
              <span className="font-mono text-xs text-slate-500">@{p.username}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NotesTab({ job }: { job: JobDetail }) {
  const { user } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [params] = useSearchParams();
  const highlight = Number(params.get('note')) || null;
  const notes = useQuery({ queryKey: ['notes', job.id], queryFn: () => api.get<Note[]>(`/api/jobs/${job.id}/notes`), refetchInterval: 30_000 });
  const people = useMentionable();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Note | null>(null);
  const usernames = useMemo(() => new Set((people.data ?? []).map((p) => p.username)), [people.data]);

  useEffect(() => {
    if (highlight && notes.data) document.getElementById(`note-${highlight}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight, notes.data]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['notes', job.id] });
    await qc.invalidateQueries({ queryKey: ['reminders'] });
  };

  const post = async () => {
    setBusy(true);
    try {
      const note = await api.post<Note>(`/api/jobs/${job.id}/notes`, { body: draft });
      setDraft('');
      await refresh();
      const who = note.tasks.filter((t) => t.assigneeId !== user.id).map((t) => t.assigneeName.split(' ')[0]);
      toast(who.length ? `Note saved. ${who.join(', ')} ${who.length === 1 ? 'has' : 'have'} been notified.` : 'Note saved.');
      if (note.unknownMentions?.length) toast(`No one here is called ${note.unknownMentions.map((n) => `@${n}`).join(', ')}, so no task was made for that.`, 'error');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const setDone = async (taskId: number, done: boolean) => {
    try {
      await api.post(`/api/tasks/${taskId}/${done ? 'complete' : 'reopen'}`);
      await refresh();
      toast(done ? 'Marked complete. The person who wrote the note has been told.' : 'Reopened');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void post();
        }}
      >
        <MentionTextarea value={draft} onChange={setDraft} people={people.data ?? []} label="New note" placeholder="Write a note. Type @ to ask someone to do something." />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-slate-500">Everyone you @mention gets a task in their Reminders.</span>
          <Button type="submit" variant="primary" disabled={busy || !draft.trim()}>
            Add note
          </Button>
        </div>
      </form>

      {notes.isLoading && <Spinner />}
      {notes.error && <ErrorBox error={notes.error} />}
      {notes.data?.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No notes yet.</p>}
      <ul className="flex flex-col gap-2" aria-label="Notes">
        {notes.data?.map((n) => (
          <li
            key={n.id}
            id={`note-${n.id}`}
            data-testid="note"
            className={cx('rounded-2xl border bg-white p-3', highlight === n.id ? 'border-brand-500 ring-2 ring-brand-200' : 'border-slate-200')}
          >
            <div className="mb-1 flex items-baseline gap-2 text-xs text-slate-500">
              <span className="font-semibold text-slate-800">{n.authorName}</span>
              <span>{fmtDateTime(n.createdAt)}</span>
              {(n.authorId === user.id || user.role === 'owner') && (
                <button type="button" className="ml-auto text-slate-400 hover:text-red-700" onClick={() => setDeleting(n)} aria-label="Delete note">
                  Delete
                </button>
              )}
            </div>
            <NoteBody body={n.body} usernames={usernames} />
            {n.tasks.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-2" aria-label="Tasks">
                {n.tasks.map((t) => (
                  <li
                    key={t.id}
                    data-testid="task"
                    data-done={!!t.completedAt}
                    className={cx('flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs', t.completedAt ? 'border-brand-200 bg-brand-50 text-brand-900' : 'border-amber-200 bg-amber-50 text-amber-900')}
                  >
                    <span aria-hidden>{t.completedAt ? '✓' : '○'}</span>
                    <span>
                      {t.assigneeName}
                      {t.completedAt ? ` · done ${fmtDateTime(t.completedAt)}` : ' · open'}
                    </span>
                    {t.assigneeId === user.id &&
                      (t.completedAt ? (
                        <button type="button" className="underline" onClick={() => void setDone(t.id, false)}>
                          Reopen
                        </button>
                      ) : (
                        <button type="button" className="font-semibold underline" onClick={() => void setDone(t.id, true)}>
                          Mark complete
                        </button>
                      ))}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {deleting && (
        <ConfirmDialog
          title="Delete this note?"
          message={deleting.tasks.length ? 'The note and its tasks are removed for everyone.' : 'The note is removed for everyone.'}
          confirmLabel="Delete"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await api.del(`/api/notes/${deleting.id}`);
              setDeleting(null);
              await refresh();
              toast('Note deleted');
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
    </div>
  );
}

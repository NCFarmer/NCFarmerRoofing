import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../api';
import type { ContactListItem } from '../types';
import { LEAD_SOURCES, LEAD_SOURCE_LABELS, STAGES, STAGE_LABELS } from '../../../shared/constants';
import { useAssignable, useStormTags } from '../hooks';
import { useSession } from '../session';
import { fullAddress } from '../format';
import { Badge, Button, ErrorBox, Segmented, Spinner, cx, inputClass, inputNarrow } from '../components/ui';

export function ContactsPage() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const scope = user.role === 'rep' ? (params.get('scope') === 'all' ? 'all' : 'mine') : 'all';
  const filters = {
    q: params.get('q') ?? '',
    rep: params.get('rep') ?? '',
    source: params.get('source') ?? '',
    storm: params.get('storm') ?? '',
    stage: params.get('stage') ?? '',
    archived: params.get('archived') === '1' ? '1' : '',
    scope,
  };
  const contacts = useQuery({ queryKey: ['contacts', filters], queryFn: () => api.get<ContactListItem[]>(`/api/contacts${qs(filters)}`), placeholderData: (prev) => prev });
  const reps = useAssignable();
  const stormTags = useStormTags();

  const setParam = (k: string, v: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v) next.set(k, v);
        else next.delete(k);
        return next;
      },
      { replace: true },
    );
  };

  // Filter as you type (short debounce so each keystroke doesn't hit the server).
  useEffect(() => {
    if (search.trim() === (params.get('q') ?? '')) return;
    const t = setTimeout(() => setParam('q', search.trim()), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const anyFilter = !!(filters.rep || filters.source || filters.storm || filters.stage || filters.archived);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Contacts</h1>
        {user.role === 'rep' && (
          <Segmented
            label="Which contacts"
            value={scope}
            onChange={(v) => setParam('scope', v === 'all' ? 'all' : '')}
            options={[
              { value: 'mine', label: 'My leads' },
              { value: 'all', label: 'All contacts' },
            ]}
          />
        )}
        {user.role !== 'crew' && (
          <Link to="/contacts/new" className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-900">
            + New contact
          </Link>
        )}
      </div>

      <input type="search" aria-label="Search contacts" placeholder="Search name, phone or address" className={inputClass} value={search} onChange={(e) => setSearch(e.target.value)} />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Contact filters">
        <select aria-label="Filter by rep" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.rep} onChange={(e) => setParam('rep', e.target.value)}>
          <option value="">All reps</option>
          {reps.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <select aria-label="Filter by lead source" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.source} onChange={(e) => setParam('source', e.target.value)}>
          <option value="">All sources</option>
          {LEAD_SOURCES.map((s) => (
            <option key={s} value={s}>
              {LEAD_SOURCE_LABELS[s]}
            </option>
          ))}
        </select>
        <select aria-label="Filter by storm tag" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.storm} onChange={(e) => setParam('storm', e.target.value)}>
          <option value="">All storm tags</option>
          {stormTags.data?.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select aria-label="Filter by stage" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.stage} onChange={(e) => setParam('stage', e.target.value)}>
          <option value="">All stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABELS[s]}
            </option>
          ))}
        </select>
        <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm">
          <input type="checkbox" checked={!!filters.archived} onChange={(e) => setParam('archived', e.target.checked ? '1' : '')} />
          Archived
        </label>
        {anyFilter && (
          <Button
            small
            variant="ghost"
            onClick={() =>
              setParams(
                (prev) => {
                  const next = new URLSearchParams(prev);
                  ['rep', 'source', 'storm', 'stage', 'archived'].forEach((k) => next.delete(k));
                  return next;
                },
                { replace: true },
              )
            }
          >
            Clear
          </Button>
        )}
      </div>

      {contacts.isLoading && <Spinner />}
      {contacts.error && <ErrorBox error={contacts.error} />}
      {contacts.data && (
        <>
          <p className="text-sm text-slate-500" aria-live="polite" data-testid="contact-count">
            {contacts.data.length} {filters.archived ? 'archived ' : ''}contact{contacts.data.length === 1 ? '' : 's'}
          </p>
          <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Contacts">
            {contacts.data.map((c) => (
              <li key={c.id} data-testid="contact-row">
                <Link to={`/contacts/${c.id}`} className="flex flex-col gap-1 p-3 hover:bg-slate-50 sm:flex-row sm:items-center sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">
                      {c.firstName} {c.lastName}
                    </div>
                    <div className="text-sm text-slate-600">{c.phone}</div>
                    {c.properties[0] && <div className="truncate text-sm text-slate-500">{fullAddress(c.properties[0])}</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-slate-500">{c.assignedRepName}</span>
                    {c.stormTag && <Badge tone="blue">{c.stormTag}</Badge>}
                    {[...new Set(c.properties.flatMap((p) => p.jobs.map((j) => j.stage)))].map((s) => (
                      <Badge key={s} tone="green">
                        {STAGE_LABELS[s]}
                      </Badge>
                    ))}
                    {c.archived && <Badge tone="amber">Archived</Badge>}
                  </div>
                </Link>
              </li>
            ))}
            {contacts.data.length === 0 && <li className="p-6 text-center text-sm text-slate-500">No contacts match.</li>}
          </ul>
        </>
      )}
    </div>
  );
}

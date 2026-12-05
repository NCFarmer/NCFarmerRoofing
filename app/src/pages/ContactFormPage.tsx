import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorText } from '../api';
import type { ContactDetail, DuplicateMatch } from '../types';
import { LEAD_SOURCES, LEAD_SOURCE_LABELS } from '../../../shared/constants';
import { useAssignable } from '../hooks';
import { useSession } from '../session';
import { Button, ErrorBox, Field, Spinner, inputClass } from '../components/ui';
import { SatelliteView, StreetInput } from '../components/MapsWidgets';

interface FormState {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  leadSource: string;
  stormTag: string;
  notes: string;
  assignedRepId: string;
  street: string;
  city: string;
  state: string;
  zip: string;
}

const LABELS: Record<string, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  phone: 'Phone',
  leadSource: 'Lead source',
  assignedRepId: 'Assigned rep',
  street: 'Street',
  city: 'City',
  state: 'State',
  zip: 'ZIP',
};

export function ContactFormPage() {
  const { id } = useParams();
  const editing = !!id;
  const { user } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const reps = useAssignable();
  const existing = useQuery({ queryKey: ['contact', Number(id)], queryFn: () => api.get<ContactDetail>(`/api/contacts/${id}`), enabled: editing });

  const [form, setForm] = useState<FormState>({
    firstName: '',
    lastName: '',
    phone: '',
    email: '',
    leadSource: '',
    stormTag: '',
    notes: '',
    assignedRepId: user.role === 'crew' ? '' : String(user.id),
    street: '',
    city: '',
    state: 'NC',
    zip: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Coordinates of the picked address suggestion; cleared when the address is changed by hand.
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);

  useEffect(() => {
    if (existing.data) {
      const c = existing.data;
      setForm((f) => ({
        ...f,
        firstName: c.firstName,
        lastName: c.lastName,
        phone: c.phone,
        email: c.email ?? '',
        leadSource: c.leadSource,
        stormTag: c.stormTag ?? '',
        notes: c.notes ?? '',
        assignedRepId: String(c.assignedRepId),
      }));
    }
  }, [existing.data]);

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    if (k === 'street' || k === 'city' || k === 'state' || k === 'zip') setCoords(null);
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setErrors((er) => {
      const { [k]: _gone, ...rest } = er;
      return rest;
    });
  };

  const required: (keyof FormState)[] = editing
    ? ['firstName', 'lastName', 'phone', 'leadSource', 'assignedRepId']
    : ['firstName', 'lastName', 'phone', 'leadSource', 'assignedRepId', 'street', 'city', 'state', 'zip'];

  const save = async (force = false) => {
    const missing = required.filter((k) => !form[k].trim());
    if (missing.length) {
      setErrors(Object.fromEntries(missing.map((k) => [k, 'Required'])));
      setMessage(`Please fill in: ${missing.map((k) => LABELS[k]).join(', ')}.`);
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const body = { ...form, assignedRepId: Number(form.assignedRepId), force, lat: coords?.lat ?? null, lng: coords?.lng ?? null };
      if (editing) {
        await api.put(`/api/contacts/${id}`, body);
        await qc.invalidateQueries({ queryKey: ['contact', Number(id)] });
        await qc.invalidateQueries({ queryKey: ['contacts'] });
        await qc.invalidateQueries({ queryKey: ['jobs'] });
        navigate(`/contacts/${id}`);
      } else {
        if (!force) {
          // Ask first so the warning is a normal answer, not an error response.
          const matches = await api.post<DuplicateMatch[]>('/api/contacts/check-duplicates', { phone: form.phone, street: form.street, city: form.city, zip: form.zip });
          if (matches.length) {
            setDuplicates(matches);
            return;
          }
        }
        const res = await api.post<{ id: number }>('/api/contacts', { ...body, force: true });
        await qc.invalidateQueries({ queryKey: ['contacts'] });
        await qc.invalidateQueries({ queryKey: ['jobs'] });
        await qc.invalidateQueries({ queryKey: ['storm-tags'] });
        navigate(`/contacts/${res.id}`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'duplicate') {
        setDuplicates(err.data?.duplicates as DuplicateMatch[]);
      } else {
        if (err instanceof ApiError && err.data?.fields) {
          setErrors(Object.fromEntries(Object.entries(err.data.fields as Record<string, string>).map(([k, v]) => [k, v === 'required' ? 'Required' : v])));
        }
        setMessage(errorText(err));
      }
    } finally {
      setBusy(false);
    }
  };

  if (editing && existing.isLoading) return <Spinner />;
  if (editing && existing.error) return <ErrorBox error={existing.error} />;

  const input = (k: keyof FormState, type = 'text', extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={LABELS[k] ? `${LABELS[k]}${required.includes(k) ? ' *' : ''}` : k} error={errors[k]}>
      {(fid) => <input id={fid} type={type} className={inputClass} value={form[k]} onChange={set(k)} aria-invalid={!!errors[k]} {...extra} />}
    </Field>
  );

  return (
    <div className="mx-auto max-w-2xl p-4">
      <h1 className="mb-4 text-xl font-semibold">{editing ? 'Edit contact' : 'New contact'}</h1>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
        className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {input('firstName', 'text', { autoComplete: 'given-name' })}
          {input('lastName', 'text', { autoComplete: 'family-name' })}
          {input('phone', 'tel', { autoComplete: 'tel', inputMode: 'tel' })}
          <Field label="Email" error={errors.email}>
            {(fid) => <input id={fid} type="email" className={inputClass} value={form.email} onChange={set('email')} aria-invalid={!!errors.email} autoComplete="email" />}
          </Field>
          <Field label="Lead source *" error={errors.leadSource}>
            {(fid) => (
              <select id={fid} className={inputClass} value={form.leadSource} onChange={set('leadSource')} aria-invalid={!!errors.leadSource}>
                <option value="">Choose…</option>
                {LEAD_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {LEAD_SOURCE_LABELS[s]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Assigned rep *" error={errors.assignedRepId}>
            {(fid) => (
              <select id={fid} className={inputClass} value={form.assignedRepId} onChange={set('assignedRepId')} aria-invalid={!!errors.assignedRepId}>
                <option value="">Choose…</option>
                {reps.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Storm tag" hint="e.g. 2026-05 Raleigh hail">
            {(fid) => <input id={fid} className={inputClass} value={form.stormTag} onChange={set('stormTag')} />}
          </Field>
        </div>

        {!editing && (
          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold text-slate-800">Property address</legend>
            <div className="sm:col-span-6">
              <Field label="Street *" error={errors.street}>
                {(fid) => (
                  <StreetInput
                    id={fid}
                    value={form.street}
                    invalid={!!errors.street}
                    onChange={(v) => {
                      setCoords(null);
                      setForm((f) => ({ ...f, street: v }));
                      setErrors(({ street: _s, ...rest }) => rest);
                    }}
                    onPick={(a) => {
                      setForm((f) => ({ ...f, street: a.street, city: a.city || f.city, state: a.state || f.state, zip: a.zip || f.zip }));
                      setCoords(a.lat !== null && a.lng !== null ? { lat: a.lat, lng: a.lng } : null);
                      setErrors(({ street: _s, city: _c, state: _st, zip: _z, ...rest }) => rest);
                    }}
                  />
                )}
              </Field>
            </div>
            <div className="sm:col-span-3">{input('city', 'text', { autoComplete: 'address-level2' })}</div>
            <div className="sm:col-span-1">{input('state', 'text', { autoComplete: 'address-level1' })}</div>
            <div className="sm:col-span-2">{input('zip', 'text', { autoComplete: 'postal-code', inputMode: 'numeric' })}</div>
            {form.street.trim() && form.city.trim() && form.state.trim() && /^\d{5}/.test(form.zip.trim()) && (
              <div className="sm:col-span-6">
                <SatelliteView address={`${form.street}, ${form.city}, ${form.state} ${form.zip}`} lat={coords?.lat ?? null} lng={coords?.lng ?? null} />
              </div>
            )}
          </fieldset>
        )}

        <Field label="Notes">{(fid) => <textarea id={fid} rows={3} className={inputClass} value={form.notes} onChange={set('notes')} />}</Field>

        {message && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {message}
          </p>
        )}

        {duplicates && duplicates.length > 0 && (
          <div role="alert" aria-label="Possible duplicate" className="rounded-xl border border-amber-300 bg-amber-50 p-3">
            <p className="mb-2 text-sm font-semibold text-amber-900">This looks like an existing contact:</p>
            <ul className="mb-3 flex flex-col gap-2">
              {duplicates.map((d) => (
                <li key={d.id} className="flex flex-col gap-2 rounded-lg bg-white p-2 text-sm sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {d.name}
                      {d.archived ? ' (archived)' : ''}
                    </div>
                    <div className="text-slate-600">
                      {d.phone}
                      {d.address ? ` · ${d.address}` : ''}
                    </div>
                    <div className="text-xs text-amber-800">Same {d.reasons.join(' and ')}</div>
                  </div>
                  <Button small onClick={() => navigate(`/contacts/${d.id}`)}>
                    Open existing
                  </Button>
                </li>
              ))}
            </ul>
            <Button variant="primary" small onClick={() => void save(true)} disabled={busy}>
              Save anyway
            </Button>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Link to={editing ? `/contacts/${id}` : '/contacts'} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-50">
            Cancel
          </Link>
          <Button type="submit" variant="primary" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </div>
  );
}

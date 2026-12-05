import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useSession } from '../session';
import { useEmailTemplates, type EmailTemplate } from './EmailDialog';
import { Button, ConfirmDialog, Field, Spinner, inputClass, useToast } from './ui';

interface EmailField {
  key: string;
  label: string;
  example: string;
}

function TemplateForm({ initial, onSaved, onCancel }: { initial: Partial<EmailTemplate>; onSaved: () => void; onCancel: () => void }) {
  const toast = useToast();
  const fields = useQuery({ queryKey: ['email-fields'], queryFn: () => api.get<EmailField[]>('/api/email-fields'), staleTime: Infinity });
  const [name, setName] = useState(initial.name ?? '');
  const [subject, setSubject] = useState(initial.subject ?? '');
  const [body, setBody] = useState(initial.body ?? '');
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // Puts {{field}} where the cursor is in the message.
  const insert = (key: string) => {
    const el = bodyRef.current;
    const tag = `{{${key}}}`;
    if (!el) return setBody((b) => b + tag);
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + tag + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    });
  };

  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
      aria-label="Email template"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          if (initial.id) await api.put(`/api/email-templates/${initial.id}`, { name, subject, body });
          else await api.post('/api/email-templates', { name, subject, body });
          toast('Template saved');
          onSaved();
        } catch (err) {
          toast(errorText(err), 'error');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Template name">{(id) => <input id={id} className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Inspection scheduled" />}</Field>
      <Field label="Subject">{(id) => <input id={id} className={inputClass} value={subject} onChange={(e) => setSubject(e.target.value)} />}</Field>
      <Field label="Message">{(id) => <textarea id={id} ref={bodyRef} rows={10} className={inputClass} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
      <Field label="Insert a customer detail" hint="Puts a {{placeholder}} at the cursor; it's replaced with the customer's details when the template is used.">
        {(id) => (
          <select
            id={id}
            className={inputClass}
            value=""
            onChange={(e) => {
              if (e.target.value) insert(e.target.value);
            }}
          >
            <option value="">Choose a detail…</option>
            {fields.data?.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label} (e.g. {f.example})
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || !subject.trim() || !body.trim()}>
          Save template
        </Button>
      </div>
    </form>
  );
}

export function EmailTemplatesAdmin() {
  const { mailFrom } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const templates = useEmailTemplates();
  const [editing, setEditing] = useState<Partial<EmailTemplate> | null>(null);
  const [deleting, setDeleting] = useState<EmailTemplate | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['email-templates'] });

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Email templates">
      <h2 className="mb-1 text-base font-semibold">Email templates</h2>
      <p className="mb-1 text-sm text-slate-500">Use them from the Email button on any job or contact; customer details are filled in.</p>
      <p className="mb-3 text-sm text-slate-500" data-testid="mail-status">
        {mailFrom
          ? `Sending from the CRM is on: emails go out from ${mailFrom}.`
          : 'Sending from the CRM is off, so emails open in Outlook, Gmail or your mail app to send. To turn it on, add your mailbox to the server settings (README, section 6b).'}
      </p>
      {templates.isLoading && <Spinner />}
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
        {templates.data?.map((t) => (
          <li key={t.id} data-testid="template-row" className="flex flex-wrap items-center gap-2 p-3 text-sm">
            <div className="mr-auto min-w-0">
              <div className="font-medium">{t.name}</div>
              <div className="truncate text-slate-500">{t.subject}</div>
            </div>
            <Button small variant="ghost" onClick={() => setEditing(t)}>
              Edit
            </Button>
            <Button small variant="ghost" className="text-red-700" onClick={() => setDeleting(t)}>
              Delete
            </Button>
          </li>
        ))}
        {templates.data?.length === 0 && <li className="p-3 text-sm text-slate-500">No templates yet.</li>}
      </ul>
      <div className="mt-3">
        {editing ? (
          <TemplateForm
            key={editing.id ?? 'new'}
            initial={editing}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              void refresh();
            }}
          />
        ) : (
          <Button onClick={() => setEditing({})}>+ New template</Button>
        )}
      </div>
      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          message="The template is removed. Emails already sent aren't affected."
          confirmLabel="Delete"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await api.del(`/api/email-templates/${deleting.id}`);
              setDeleting(null);
              await refresh();
              toast('Template deleted');
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
    </section>
  );
}

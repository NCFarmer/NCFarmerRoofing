import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { DocumentItem, JobDetail } from '../types';
import { DOC_TYPES, DOC_TYPE_LABELS, type DocType } from '../../../shared/constants';
import { fmtDateTime, fmtSize } from '../format';
import { Button, ConfirmDialog, ErrorBox, Field, Spinner, cx, inputClass, useToast, inputNarrow } from './ui';
import { DocPreview } from './DocPreview';
import { DownloadLink } from './DownloadLink';

export function FilesTab({ job }: { job: JobDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const docs = useQuery({ queryKey: ['documents', job.id], queryFn: () => api.get<DocumentItem[]>(`/api/jobs/${job.id}/documents`) });
  const [type, setType] = useState<DocType | ''>('');
  const [filter, setFilter] = useState<DocType | ''>('');
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<DocumentItem | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [deleting, setDeleting] = useState<DocumentItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const canManage = job.permissions.manageDocuments;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['documents', job.id] });
    await qc.invalidateQueries({ queryKey: ['contact', job.contact.id] });
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length || !type) return;
    setUploading(true);
    let ok = 0;
    for (const f of [...files]) {
      const form = new FormData();
      form.append('type', type);
      form.append('file', f);
      try {
        await api.post(`/api/jobs/${job.id}/documents`, form);
        ok++;
      } catch (err) {
        toast(`${f.name}: ${errorText(err)}`, 'error');
      }
    }
    setUploading(false);
    if (ok) toast(`Uploaded ${ok} file${ok === 1 ? '' : 's'} as ${DOC_TYPE_LABELS[type]}`);
    await refresh();
  };

  const rename = async () => {
    if (!renaming) return;
    try {
      await api.patch(`/api/documents/${renaming.id}`, { fileName: renaming.name });
      setRenaming(null);
      await refresh();
      toast('File renamed');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const list = (docs.data ?? []).filter((d) => !filter || d.type === filter);

  return (
    <div className="flex flex-col gap-3">
      {canManage && (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-3">
          <Field label="Document type">
            {(id) => (
              <select id={id} className={cx(inputNarrow, 'w-auto')} value={type} onChange={(e) => setType(e.target.value as DocType)}>
                <option value="">Choose type…</option>
                {DOC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {DOC_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Button variant="primary" disabled={!type || uploading} onClick={() => input.current?.click()}>
            {uploading ? 'Uploading…' : 'Upload file'}
          </Button>
          {!type && <span className="text-xs text-slate-500">Pick a type first.</span>}
          <input
            ref={input}
            type="file"
            data-testid="document-input"
            accept="application/pdf,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void upload(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      )}

      <div className="flex items-center gap-2">
        <select aria-label="Filter by document type" className={cx(inputNarrow, 'w-auto py-1.5')} value={filter} onChange={(e) => setFilter(e.target.value as DocType | '')}>
          <option value="">All types</option>
          {DOC_TYPES.map((t) => (
            <option key={t} value={t}>
              {DOC_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <span className="text-sm text-slate-500" data-testid="file-count">
          {list.length} file{list.length === 1 ? '' : 's'}
        </span>
      </div>

      {docs.isLoading && <Spinner />}
      {docs.error && <ErrorBox error={docs.error} />}
      {docs.data && list.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No files.</p>}
      {list.length > 0 && (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white" aria-label="Files">
          {list.map((d) => (
            <li key={d.id} data-testid="file-row" className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                {renaming?.id === d.id ? (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void rename();
                    }}
                  >
                    <input aria-label="New file name" className={inputClass} value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} autoFocus />
                    <Button small type="submit" variant="primary" disabled={!renaming.name.trim()}>
                      Save
                    </Button>
                    <Button small onClick={() => setRenaming(null)}>
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <>
                    <div className="truncate font-medium" data-testid="file-name">
                      {d.fileName}
                    </div>
                    <div className="text-xs text-slate-500">
                      {DOC_TYPE_LABELS[d.type]} · {fmtSize(d.size)} · {d.uploadedByName} · {fmtDateTime(d.createdAt)}
                    </div>
                  </>
                )}
              </div>
              {renaming?.id !== d.id && (
                <div className="flex flex-wrap gap-1.5">
                  <Button small onClick={() => setPreview(d)}>
                    Preview
                  </Button>
                  <DownloadLink href={`/api/documents/${d.id}/file?download=1`} fileName={d.fileName} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium hover:bg-slate-50">
                    Download
                  </DownloadLink>
                  {canManage && (
                    <>
                      <Button small variant="ghost" onClick={() => setRenaming({ id: d.id, name: d.fileName.replace(/\.[a-z0-9]{1,6}$/i, '') })}>
                        Rename
                      </Button>
                      <Button small variant="ghost" className="text-red-700" onClick={() => setDeleting(d)}>
                        Delete
                      </Button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {preview && <DocPreview doc={preview} onClose={() => setPreview(null)} />}
      {deleting && (
        <ConfirmDialog
          title="Delete file?"
          message={`"${deleting.fileName}" will be removed for good.`}
          confirmLabel="Delete"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await api.del(`/api/documents/${deleting.id}`);
              setDeleting(null);
              await refresh();
              toast('File deleted');
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
    </div>
  );
}

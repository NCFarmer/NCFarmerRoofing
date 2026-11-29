import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { discard, flush, getItem, onUploaded, startQueue, subscribe, type QueueState } from '../uploadQueue';
import { Button, Modal, cx } from './ui';
import { fmtDateTime } from '../format';
import { ALBUM_LABELS } from '../../../shared/constants';

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function useUploadQueue() {
  const [state, setState] = useState<QueueState>({ items: [], uploading: false });
  useEffect(() => subscribe(setState), []);
  return state;
}

function QueueThumb({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    void getItem(id).then((item) => {
      if (item) {
        u = URL.createObjectURL(item.blob);
        setUrl(u);
      }
    });
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id]);
  return url ? <img src={url} alt="" className="h-12 w-12 shrink-0 rounded object-cover" /> : <div className="h-12 w-12 shrink-0 rounded bg-slate-200" />;
}

export function OfflineBadge() {
  const qc = useQueryClient();
  const state = useUploadQueue();
  const online = useOnline();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    startQueue();
    return onUploaded((jobId) => {
      void qc.invalidateQueries({ queryKey: ['photos', jobId] });
      void qc.invalidateQueries({ queryKey: ['feed'] });
    });
  }, [qc]);

  const waiting = state.items.length;
  const failed = useMemo(() => state.items.filter((i) => i.failed).length, [state.items]);

  // The panel stays open after the last upload finishes so the person sees it went through.
  if (waiting === 0 && online && !open) return null;

  return (
    <>
      {(waiting > 0 || !online) && (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={waiting ? `${waiting} upload${waiting === 1 ? '' : 's'} waiting` : 'Offline'}
        data-testid="offline-badge"
        className={cx(
          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold',
          failed ? 'bg-red-100 text-red-800' : online ? 'bg-amber-100 text-amber-900' : 'bg-slate-200 text-slate-800',
        )}
      >
        {!online && <span>Offline</span>}
        {waiting > 0 && (
          <span>
            <span aria-hidden>⇪ </span>
            {waiting} waiting
          </span>
        )}
      </button>
      )}
      {open && (
        <Modal
          title="Waiting uploads"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>Close</Button>
              <Button variant="primary" disabled={state.uploading || waiting === 0} onClick={() => void flush(true)}>
                Retry now
              </Button>
            </>
          }
        >
          {!online && <p className="mb-3 rounded-lg bg-slate-100 p-3 text-sm">You're offline. Photos are saved on this device and will upload when the connection returns.</p>}
          {state.uploading && <p className="mb-3 text-sm text-slate-600">Uploading…</p>}
          {waiting === 0 ? (
            <p className="text-sm text-slate-600">Nothing is waiting to upload.</p>
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Waiting uploads">
              {state.items.map((i) => (
                <li key={i.id} className="flex items-center gap-3 rounded-lg border border-slate-200 p-2">
                  <QueueThumb id={i.id} />
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="truncate font-medium">{i.jobLabel}</div>
                    <div className="text-xs text-slate-500">
                      {ALBUM_LABELS[i.album]} · added {fmtDateTime(i.createdAt)}
                    </div>
                    {i.lastError && <div className={cx('text-xs', i.failed ? 'text-red-600' : 'text-slate-500')}>{i.lastError}</div>}
                  </div>
                  {i.failed && (
                    <Button small variant="ghost" onClick={() => void discard(i.id)}>
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
    </>
  );
}

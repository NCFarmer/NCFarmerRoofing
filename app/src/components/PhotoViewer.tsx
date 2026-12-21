import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { JobDetail, PhotoItem } from '../types';
import { ALBUM_LABELS, PHOTO_TAGS } from '../../../shared/constants';
import { fmtDateTime, fmtLocation } from '../format';
import { canCopyImage, canShareFiles, copyPhotosToClipboard, photoFiles, sharePhotos } from '../share';
import { useSession } from '../session';
import { Button, ConfirmDialog, cx, inputClass, useToast } from './ui';
import { MarkupEditor } from './MarkupEditor';
import { DownloadLink } from './DownloadLink';

export function PhotoViewer({
  job,
  photos,
  index,
  onIndex,
  onClose,
  onOpenPhoto,
}: {
  job: JobDetail;
  photos: PhotoItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onOpenPhoto: (id: number) => void;
}) {
  const { user } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const photo = photos[index];
  const [caption, setCaption] = useState(photo.caption ?? '');
  const [savingCaption, setSavingCaption] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [markup, setMarkup] = useState(false);
  const [prepared, setPrepared] = useState<File[] | null>(null);
  const shareSupported = useMemo(canShareFiles, []);
  const copySupported = useMemo(canCopyImage, []);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const canEdit = job.permissions.editPhoto;
  const canDelete = job.permissions.edit || (user.role === 'crew' && photo.takenByUserId === user.id);

  useEffect(() => {
    setCaption(photo.caption ?? '');
    setPrepared(null);
  }, [photo.id, photo.caption]);

  // Tracks where we're heading, so quick repeated presses don't reuse a stale index.
  const pos = useRef(index);
  useEffect(() => {
    pos.current = index;
  }, [index]);
  const go = (i: number) => {
    if (i < 0 || i > photos.length - 1 || i === pos.current) return;
    pos.current = i;
    onIndex(i);
  };
  const prev = () => go(pos.current - 1);
  const next = () => go(pos.current + 1);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (markup || confirmDelete) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['photos', job.id] });

  const saveCaption = async () => {
    setSavingCaption(true);
    try {
      await api.patch(`/api/photos/${photo.id}`, { caption });
      await refresh();
      toast('Caption saved');
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setSavingCaption(false);
    }
  };

  const addTag = async (tag: string) => {
    try {
      await api.post(`/api/photos/${photo.id}/tags`, { tag });
      await refresh();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const removeTag = async (tag: string) => {
    try {
      await api.del(`/api/photos/${photo.id}/tags/${encodeURIComponent(tag)}`);
      await refresh();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const share = async () => {
    try {
      const files = prepared ?? (await photoFiles([photo]));
      setPrepared(files);
      await sharePhotos(files);
      setPrepared(null);
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') toast('Photo is ready. Tap Share again.');
      else toast(errorText(err), 'error');
    }
  };

  const original = photo.originalPhotoId;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white" role="dialog" aria-modal="true" aria-label="Photo viewer">
      <div className="flex items-center gap-2 px-3 py-2">
        <span className="text-sm text-slate-300" data-testid="viewer-position">
          {index + 1} / {photos.length}
        </span>
        <button type="button" onClick={onClose} aria-label="Close viewer" className="ml-auto rounded-lg px-3 py-1.5 text-sm hover:bg-white/10">
          ✕ Close
        </button>
      </div>

      <div
        className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center select-none"
        data-testid="viewer-stage"
        onPointerDown={(e) => (swipeStart.current = { x: e.clientX, y: e.clientY })}
        onPointerUp={(e) => {
          const s = swipeStart.current;
          swipeStart.current = null;
          if (!s) return;
          const dx = e.clientX - s.x;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - s.y)) {
            if (dx < 0) next();
            else prev();
          }
        }}
      >
        <img key={photo.id} src={`/api/photos/${photo.id}/display`} alt={photo.caption || 'Job photo'} draggable={false} className="max-h-full max-w-full object-contain" data-testid="viewer-image" data-photo-id={photo.id} />
        <button
          type="button"
          aria-label="Previous photo"
          onClick={prev}
          disabled={index === 0}
          className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-xl disabled:opacity-30"
        >
          ‹
        </button>
        <button
          type="button"
          aria-label="Next photo"
          onClick={next}
          disabled={index === photos.length - 1}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-xl disabled:opacity-30"
        >
          ›
        </button>
      </div>

      <div className="max-h-[45dvh] overflow-y-auto bg-slate-900 px-4 py-3 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4" aria-label="Photo stamp">
          <div>
            <dt className="text-xs text-slate-400">Taken</dt>
            <dd data-testid="stamp-time">{fmtDateTime(photo.takenAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Location</dt>
            <dd data-testid="stamp-location">{fmtLocation(photo.lat, photo.lng)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Taken by</dt>
            <dd data-testid="stamp-by">{photo.takenByName}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">Job</dt>
            <dd data-testid="stamp-job">
              #{job.id} · {job.property.street} · {ALBUM_LABELS[photo.album]}
            </dd>
          </div>
        </dl>
        {original && (
          <p className="mt-2 text-xs text-amber-300">
            Marked-up copy.{' '}
            <button type="button" className="underline" onClick={() => onOpenPhoto(original)}>
              View original
            </button>
          </p>
        )}

        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <label htmlFor="caption" className="sr-only">
            Caption
          </label>
          <input
            id="caption"
            placeholder={canEdit ? 'Add a caption' : 'No caption'}
            disabled={!canEdit}
            className={cx(inputClass, 'flex-1 bg-white text-slate-900')}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveCaption()}
          />
          {canEdit && (
            <Button variant="primary" disabled={savingCaption || caption === (photo.caption ?? '')} onClick={() => void saveCaption()}>
              Save caption
            </Button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5" aria-label="Tags">
          {photo.tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-xs">
              {t}
              {canEdit && (
                <button type="button" aria-label={`Remove tag ${t}`} onClick={() => void removeTag(t)} className="ml-0.5 rounded-full px-1 hover:bg-white/20">
                  ×
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <select
              aria-label="Add a tag"
              className="rounded-full border border-white/30 bg-slate-800 px-2.5 py-1 text-xs"
              value=""
              onChange={(e) => e.target.value && void addTag(e.target.value)}
            >
              <option value="">+ Tag</option>
              {PHOTO_TAGS.filter((t) => !photo.tags.includes(t)).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {canEdit && (
            <Button small onClick={() => setMarkup(true)}>
              Mark up
            </Button>
          )}
          {shareSupported && (
            <Button small onClick={() => void share()}>
              {prepared ? 'Share now' : 'Share'}
            </Button>
          )}
          {copySupported && (
            <Button
              small
              onClick={async () => {
                try {
                  await copyPhotosToClipboard([photo]);
                  toast('Photo copied. Paste it into a text or email.');
                } catch (err) {
                  toast(errorText(err), 'error');
                }
              }}
            >
              Copy
            </Button>
          )}
          <DownloadLink href={`/api/photos/${photo.id}/original?download=1`} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-800">
            Download
          </DownloadLink>
          {canDelete && (
            <Button small variant="danger" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
        </div>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title="Delete this photo?"
          message="The photo and its file are removed for good."
          confirmLabel="Delete"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            try {
              await api.del(`/api/photos/${photo.id}`);
              setConfirmDelete(false);
              toast('Photo deleted');
              if (photos.length <= 1) onClose();
              else if (index >= photos.length - 1) onIndex(index - 1);
              await refresh();
            } catch (err) {
              toast(errorText(err), 'error');
            }
          }}
        />
      )}
      {markup && (
        <MarkupEditor
          photo={photo}
          onClose={() => setMarkup(false)}
          onSaved={async (created) => {
            setMarkup(false);
            await refresh();
            toast('Marked-up copy saved. The original is kept.');
            onOpenPhoto(created.id);
          }}
        />
      )}
    </div>
  );
}

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { BoardJob, DocumentItem, JobDetail, PhotoItem, ShareLinkItem } from '../types';
import { ALBUMS, ALBUM_LABELS, PHOTO_TAGS, type Album } from '../../../shared/constants';

/** The grid shows one section per album, Build first so the build photos are kept apart from the rest. */
const SECTION_ORDER: Album[] = ['build', ...ALBUMS.filter((a) => a !== 'build')];

/** Where new photos go unless changed: Build for crew, and for jobs being (or just) built. */
export function defaultAlbum(role: string, stage: string): Album {
  return role === 'crew' || stage === 'job_scheduled' || stage === 'build_complete' ? 'build' : 'inspection';
}
import { enqueue } from '../uploadQueue';
import { useUploadQueue } from './OfflineBadge';
import { useSession } from '../session';
import { fmtDateTime, fmtLocation, localDay } from '../format';
import { canCopyImage, canShareFiles, copyPhotosToClipboard, copyText, photoFiles, sharePhotos } from '../share';
import { Badge, Button, ConfirmDialog, ErrorBox, Field, Modal, Spinner, cx, inputClass, useToast, inputNarrow } from './ui';
import { PhotoViewer } from './PhotoViewer';
import { useUpdateParams } from '../useUpdateParams';
import { DownloadLink } from './DownloadLink';

function getPosition(): Promise<GeolocationPosition | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 });
  });
}

export function usePhotos(jobId: number) {
  return useQuery({ queryKey: ['photos', jobId], queryFn: () => api.get<PhotoItem[]>(`/api/jobs/${jobId}/photos`) });
}

function CopyToJobDialog({ job, ids, onClose, onDone }: { job: JobDetail; ids: number[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const jobs = useQuery({ queryKey: ['jobs', {}], queryFn: () => api.get<BoardJob[]>('/api/jobs') });
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<number | null>(null);
  const [album, setAlbum] = useState<'' | Album>('');
  const [busy, setBusy] = useState(false);
  const options = (jobs.data ?? [])
    .filter((j) => j.id !== job.id && j.canUploadPhoto)
    .filter((j) => !search.trim() || `${j.homeownerName} ${j.address} #${j.id}`.toLowerCase().includes(search.trim().toLowerCase()));

  const copy = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api.post('/api/photos/bulk', { action: 'copy', ids, targetJobId: target, album: album || undefined });
      await qc.invalidateQueries({ queryKey: ['photos', target] });
      toast(`Copied ${ids.length} photo${ids.length === 1 ? '' : 's'} to job #${target}`);
      onDone();
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Copy ${ids.length} photo${ids.length === 1 ? '' : 's'} to another job`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!target || busy} onClick={() => void copy()}>
            Copy
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <input type="search" aria-label="Search jobs" placeholder="Search homeowner or address" className={inputClass} value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="max-h-64 overflow-y-auto rounded-lg border border-slate-200" role="radiogroup" aria-label="Target job">
          {jobs.isLoading && <Spinner />}
          {options.map((j) => (
            <li key={j.id}>
              <label className="flex cursor-pointer items-start gap-2 border-b border-slate-100 p-2.5 text-sm last:border-0 hover:bg-slate-50">
                <input type="radio" name="target-job" className="mt-1" checked={target === j.id} onChange={() => setTarget(j.id)} />
                <span>
                  <span className="font-medium">{j.homeownerName}</span> · Job #{j.id}
                  <span className="block text-slate-500">{j.address}</span>
                </span>
              </label>
            </li>
          ))}
          {jobs.data && options.length === 0 && <li className="p-3 text-sm text-slate-500">No other jobs match.</li>}
        </ul>
        <Field label="Album in the other job">
          {(id) => (
            <select id={id} className={inputClass} value={album} onChange={(e) => setAlbum(e.target.value as Album | '')}>
              <option value="">Keep each photo's album</option>
              {ALBUMS.map((a) => (
                <option key={a} value={a}>
                  {ALBUM_LABELS[a]}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </Modal>
  );
}

function ShareLinkDialog({ job, selectedIds, onClose }: { job: JobDetail; selectedIds: number[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<'all' | 'selected'>(selectedIds.length ? 'selected' : 'all');
  const [result, setResult] = useState<{ url: string; copied: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const link = await api.post<ShareLinkItem>(`/api/jobs/${job.id}/share-links`, { photoIds: scope === 'selected' ? selectedIds : undefined });
      const url = `${window.location.origin}${link.path}`;
      const copied = await copyText(url);
      setResult({ url, copied });
      await qc.invalidateQueries({ queryKey: ['share-links', job.id] });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Share gallery link"
      onClose={onClose}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void create()}>
              Create and copy link
            </Button>
          </>
        )
      }
    >
      {!result ? (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-slate-600">Anyone with the link can view these photos without a password. You can turn the link off at any time.</p>
          <label className="flex items-center gap-2">
            <input type="radio" name="scope" checked={scope === 'all'} onChange={() => setScope('all')} /> All photos on this job
          </label>
          <label className={cx('flex items-center gap-2', !selectedIds.length && 'text-slate-400')}>
            <input type="radio" name="scope" disabled={!selectedIds.length} checked={scope === 'selected'} onChange={() => setScope('selected')} /> Only the {selectedIds.length} selected
            photo{selectedIds.length === 1 ? '' : 's'}
          </label>
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2 text-sm">
          <p className="font-medium">{result.copied ? 'Link copied to the clipboard.' : 'Link created. Copy it below.'}</p>
          <input readOnly aria-label="Share link" className={inputClass} value={result.url} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
    </Modal>
  );
}

function ShareLinksList({ job }: { job: JobDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const links = useQuery({ queryKey: ['share-links', job.id], queryFn: () => api.get<ShareLinkItem[]>(`/api/jobs/${job.id}/share-links`), enabled: job.permissions.share });
  if (!links.data?.length) return null;
  const off = async (id: number) => {
    try {
      await api.post(`/api/share-links/${id}/deactivate`);
      await qc.invalidateQueries({ queryKey: ['share-links', job.id] });
      toast('Link turned off');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  return (
    <section className="mt-6" aria-label="Share links">
      <h3 className="mb-2 text-sm font-semibold">Share links</h3>
      <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
        {links.data.map((l) => {
          const url = `${window.location.origin}${l.path}`;
          return (
            <li key={l.id} data-testid="share-link-row" className="flex flex-wrap items-center gap-2 p-3 text-sm">
              <div className="mr-auto min-w-0">
                <div className="truncate font-mono text-xs">{url}</div>
                <div className="text-xs text-slate-500">
                  {l.scope === 'all' ? 'All photos' : `${l.photoCount} photo${l.photoCount === 1 ? '' : 's'}`} · {l.createdByName} · {fmtDateTime(l.createdAt)}
                </div>
              </div>
              {l.active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Off</Badge>}
              {l.active && job.permissions.share && (
                <>
                  <Button
                    small
                    variant="ghost"
                    onClick={async () => {
                      const ok = await copyText(url);
                      toast(ok ? 'Link copied' : 'Could not copy; select the link text instead', ok ? 'ok' : 'error');
                    }}
                  >
                    Copy link
                  </Button>
                  <Button small onClick={() => void off(l.id)}>
                    Turn off
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function BeforeAfter({ photos, onClose }: { photos: PhotoItem[]; onClose: () => void }) {
  const initialBefore = photos.find((p) => p.tags.includes('before')) ?? photos[photos.length - 1];
  const initialAfter = photos.find((p) => p.tags.includes('after') && p.id !== initialBefore?.id) ?? photos.find((p) => p.id !== initialBefore?.id) ?? photos[0];
  const [before, setBefore] = useState(initialBefore?.id ?? 0);
  const [after, setAfter] = useState(initialAfter?.id ?? 0);
  const label = (p: PhotoItem) => `${ALBUM_LABELS[p.album]} · ${fmtDateTime(p.takenAt)}${p.caption ? ` · ${p.caption}` : ''}`;
  const pick = (value: number, set: (n: number) => void, name: string) => (
    <select aria-label={name} className={inputClass} value={value} onChange={(e) => set(Number(e.target.value))}>
      {photos.map((p) => (
        <option key={p.id} value={p.id}>
          {label(p)}
        </option>
      ))}
    </select>
  );
  return (
    <Modal title="Before and after" onClose={onClose} wide>
      <div className="grid grid-cols-2 gap-2 sm:gap-4">
        {[
          ['Before', before, setBefore] as const,
          ['After', after, setAfter] as const,
        ].map(([name, value, set]) => (
          <figure key={name} className="flex min-w-0 flex-col gap-2">
            <figcaption className="text-sm font-semibold">{name}</figcaption>
            {pick(value, set, `${name} photo`)}
            <img src={`/api/photos/${value}/display`} alt={`${name} photo`} data-testid={`${name.toLowerCase()}-image`} className="aspect-square w-full rounded-lg bg-slate-100 object-contain" />
          </figure>
        ))}
      </div>
    </Modal>
  );
}

export function PhotosTab({ job }: { job: JobDetail }) {
  const { user } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const photos = usePhotos(job.id);
  const queue = useUploadQueue();
  const [params] = useSearchParams();
  const [uploadAlbum, setUploadAlbum] = useState<Album>(() => defaultAlbum(user.role, job.stage));
  const [filters, setFilters] = useState({ album: '', tag: '', date: '', person: '' });
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<null | 'copy' | 'share-link' | 'before-after' | 'delete'>(null);
  const [bulkAlbum, setBulkAlbum] = useState('');
  const [bulkTag, setBulkTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  const [makingPdf, setMakingPdf] = useState(false);
  const [madePdf, setMadePdf] = useState<{ doc: DocumentItem; count: number } | null>(null);
  const [preparedShare, setPreparedShare] = useState<File[] | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const rollInput = useRef<HTMLInputElement>(null);
  const positionPromise = useRef<Promise<GeolocationPosition | null> | null>(null);
  const shareSupported = useMemo(canShareFiles, []);
  const copySupported = useMemo(canCopyImage, []);

  const all = photos.data ?? [];
  // In section order (Build, Inspection, Adjuster meeting, Completion), so the viewer, Select all and Make PDF follow what's on screen.
  const visible = useMemo(
    () =>
      SECTION_ORDER.flatMap((a) => all.filter((p) => p.album === a)).filter(
        (p) =>
          (!filters.album || p.album === filters.album) &&
          (!filters.tag || p.tags.includes(filters.tag)) &&
          (!filters.date || localDay(p.takenAt) === filters.date) &&
          (!filters.person || String(p.takenByUserId) === filters.person),
      ),
    [all, filters],
  );
  const people = useMemo(() => [...new Map(all.map((p) => [p.takenByUserId, p.takenByName])).entries()], [all]);
  const waitingHere = queue.items.filter((i) => i.jobId === job.id).length;
  const selectedIds = [...selected].filter((id) => all.some((p) => p.id === id));
  const selectedPhotos = all.filter((p) => selected.has(p.id));
  const none = selectedIds.length === 0;
  const canDelete = job.permissions.edit || (user.role === 'crew' && selectedPhotos.every((p) => p.takenByUserId === user.id));
  const viewerId = Number(params.get('photo')) || null;
  const viewerIndex = viewerId ? visible.findIndex((p) => p.id === viewerId) : -1;

  useEffect(() => setPreparedShare(null), [selected]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['photos', job.id] });

  const addFiles = async (files: FileList | null, source: 'camera' | 'roll') => {
    if (!files?.length) return;
    const list = [...files];
    let lat: number | null = null;
    let lng: number | null = null;
    if (source === 'camera') {
      const pos = await (positionPromise.current ?? getPosition());
      if (pos) {
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
      }
    }
    const now = new Date().toISOString();
    await enqueue(
      list.map((f) => ({
        jobId: job.id,
        jobLabel: `${job.contact.firstName} ${job.contact.lastName} · ${job.property.street}`,
        album: uploadAlbum,
        source,
        blob: f,
        fileName: f.name || 'photo.jpg',
        mimeType: f.type || 'image/jpeg',
        takenAt: source === 'camera' ? now : new Date(f.lastModified || Date.now()).toISOString(),
        lat,
        lng,
        tzOffset: new Date().getTimezoneOffset(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? '',
        takenByUserId: user.id,
      })),
    );
    toast(navigator.onLine ? `Uploading ${list.length} photo${list.length === 1 ? '' : 's'}…` : `Saved ${list.length} photo${list.length === 1 ? '' : 's'} on this device; will upload when back online`);
  };

  const toggle = (id: number, on?: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      const want = on ?? !n.has(id);
      if (want) n.add(id);
      else n.delete(id);
      return n;
    });

  // Drag across thumbnails to select (pointer events work for mouse and touch).
  const dragMode = useRef<null | boolean>(null);
  const onPointerDown = (e: React.PointerEvent, id: number) => {
    if (!selecting) return;
    e.preventDefault();
    const turnOn = !selected.has(id);
    dragMode.current = turnOn;
    toggle(id, turnOn);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (dragMode.current === null) return;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-photo-id]') as HTMLElement | null;
    if (el) toggle(Number(el.dataset.photoId), dragMode.current);
  };
  useEffect(() => {
    const end = () => (dragMode.current = null);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, []);

  const bulk = async (body: Record<string, unknown>, msg: string) => {
    setBusy(true);
    try {
      await api.post('/api/photos/bulk', { ...body, ids: selectedIds });
      await refresh();
      toast(msg);
      return true;
    } catch (err) {
      toast(errorText(err), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const shareSelected = async () => {
    try {
      const files = preparedShare ?? (await photoFiles(selectedPhotos));
      setPreparedShare(files);
      await sharePhotos(files);
      setPreparedShare(null);
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === 'AbortError') return; // closed the share sheet
      if (name === 'NotAllowedError') toast('Photos are ready. Tap Share again to open the share sheet.');
      else toast(errorText(err), 'error');
    }
  };

  const updateParams = useUpdateParams();
  const openViewer = (id: number) => updateParams({ photo: String(id) });
  const closeViewer = () => updateParams({ photo: null });

  if (photos.isLoading) return <Spinner />;
  if (photos.error) return <ErrorBox error={photos.error} />;

  return (
    <div className="flex flex-col gap-3">
      {job.permissions.uploadPhoto && (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-3">
          <Field label="Album for new photos">
            {(id) => (
              <select id={id} className={cx(inputNarrow, 'w-auto')} value={uploadAlbum} onChange={(e) => setUploadAlbum(e.target.value as Album)}>
                {ALBUMS.map((a) => (
                  <option key={a} value={a}>
                    {ALBUM_LABELS[a]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Button
            variant="primary"
            onClick={() => {
              positionPromise.current = getPosition();
              cameraInput.current?.click();
            }}
          >
            Take photo
          </Button>
          <Button onClick={() => rollInput.current?.click()}>Upload</Button>
          <input
            ref={cameraInput}
            data-testid="camera-input"
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              void addFiles(e.target.files, 'camera');
              e.target.value = '';
            }}
          />
          <input
            ref={rollInput}
            data-testid="upload-input"
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void addFiles(e.target.files, 'roll');
              e.target.value = '';
            }}
          />
          {waitingHere > 0 && (
            <span className="text-sm text-amber-800" role="status">
              {waitingHere} photo{waitingHere === 1 ? '' : 's'} waiting to upload
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Photo filters">
        <select aria-label="Filter by album" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.album} onChange={(e) => setFilters({ ...filters, album: e.target.value })}>
          <option value="">All albums</option>
          {ALBUMS.map((a) => (
            <option key={a} value={a}>
              {ALBUM_LABELS[a]}
            </option>
          ))}
        </select>
        <select aria-label="Filter by tag" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.tag} onChange={(e) => setFilters({ ...filters, tag: e.target.value })}>
          <option value="">All tags</option>
          {PHOTO_TAGS.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <input type="date" aria-label="Filter by date" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.date} onChange={(e) => setFilters({ ...filters, date: e.target.value })} />
        <select aria-label="Filter by person" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.person} onChange={(e) => setFilters({ ...filters, person: e.target.value })}>
          <option value="">Everyone</option>
          {people.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {(filters.album || filters.tag || filters.date || filters.person) && (
          <Button small variant="ghost" onClick={() => setFilters({ album: '', tag: '', date: '', person: '' })}>
            Clear
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm text-slate-500" data-testid="photo-count">
          {visible.length} of {all.length} photo{all.length === 1 ? '' : 's'}
        </span>
        {all.length > 0 && (
          <Button
            small
            variant={selecting ? 'primary' : 'secondary'}
            onClick={() => {
              setSelecting(!selecting);
              setSelected(new Set());
            }}
          >
            {selecting ? 'Done selecting' : 'Select'}
          </Button>
        )}
        {all.length > 0 && !selecting && (
          // One tap: turn on selection with every photo (matching the filters) already picked.
          <Button
            small
            onClick={() => {
              setSelecting(true);
              setSelected(new Set(visible.map((p) => p.id)));
            }}
          >
            Select all
          </Button>
        )}
        {all.length >= 2 && (
          <Button small onClick={() => setDialog('before-after')}>
            Before and after
          </Button>
        )}
        {job.permissions.share && all.length > 0 && (
          <>
            <Button small onClick={() => setDialog('share-link')}>
              Share link
            </Button>
            <Link to={`/jobs/${job.id}/report`} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium hover:bg-slate-50">
              Photo report
            </Link>
          </>
        )}
      </div>

      {selecting && (
        <div className="sticky top-14 z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-brand-200 bg-brand-50 p-2.5" role="toolbar" aria-label="Selected photos">
          <span className="text-sm font-semibold" data-testid="selected-count">
            {selectedIds.length} selected
          </span>
          <Button small onClick={() => setSelected(new Set(visible.map((p) => p.id)))}>
            Select all
          </Button>
          {/* Every action stays in place (disabled until photos are picked) so the grid never jumps while selecting. */}
          {job.permissions.editPhoto && (
            <>
              <select
                aria-label="Move to album"
                disabled={none}
                className={cx(inputNarrow, 'w-auto py-1 text-sm')}
                value={bulkAlbum}
                onChange={async (e) => {
                  const album = e.target.value;
                  setBulkAlbum('');
                  if (album) await bulk({ action: 'move', album }, `Moved ${selectedIds.length} to ${ALBUM_LABELS[album as Album]}`);
                }}
              >
                <option value="">Move to album…</option>
                {ALBUMS.map((a) => (
                  <option key={a} value={a}>
                    {ALBUM_LABELS[a]}
                  </option>
                ))}
              </select>
              <select
                aria-label="Add tag"
                disabled={none}
                className={cx(inputNarrow, 'w-auto py-1 text-sm')}
                value={bulkTag}
                onChange={async (e) => {
                  const tag = e.target.value;
                  setBulkTag('');
                  if (tag) await bulk({ action: 'tag', tag }, `Tagged ${selectedIds.length} "${tag}"`);
                }}
              >
                <option value="">Add tag…</option>
                {PHOTO_TAGS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </>
          )}
          {/* Crew only see their own builds, so they don't copy photos between jobs. */}
          {user.role !== 'crew' && (
            <Button small onClick={() => setDialog('copy')} disabled={busy || none}>
              Copy to job
            </Button>
          )}
          {shareSupported && (
            <Button small disabled={none} onClick={() => void shareSelected()}>
              {preparedShare ? 'Share now' : 'Share'}
            </Button>
          )}
          {copySupported && (
            <Button
              small
              disabled={none || copying}
              onClick={async () => {
                setCopying(true);
                try {
                  // Keep the grid's order, so they paste in the order they're shown.
                  await copyPhotosToClipboard(visible.filter((p) => selected.has(p.id)));
                  toast(selectedIds.length === 1 ? 'Photo copied. Paste it into a text or email.' : `${selectedIds.length} photos copied. Paste them into your email.`);
                } catch (err) {
                  toast(errorText(err), 'error');
                } finally {
                  setCopying(false);
                }
              }}
            >
              {copying ? 'Copying…' : 'Copy'}
            </Button>
          )}
          {none ? (
            <Button small disabled>
              Download
            </Button>
          ) : (
            <DownloadLink
              href={`/api/photo-zip?ids=${selectedIds.join(',')}`}
              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium hover:bg-slate-50"
            >
              Download
            </DownloadLink>
          )}
          {job.permissions.manageDocuments && (
            <Button
              small
              disabled={none || makingPdf}
              data-testid="make-pdf"
              onClick={async () => {
                setMakingPdf(true);
                try {
                  // One photo per page; the server puts them newest first.
                  const ids = visible.filter((p) => selected.has(p.id)).map((p) => p.id);
                  const doc = await api.post<DocumentItem>(`/api/jobs/${job.id}/photo-pdf`, { photoIds: ids });
                  setMadePdf({ doc, count: ids.length });
                  void qc.invalidateQueries({ queryKey: ['documents', job.id] });
                  void qc.invalidateQueries({ queryKey: ['contact', job.contact.id] });
                } catch (err) {
                  toast(errorText(err), 'error');
                } finally {
                  setMakingPdf(false);
                }
              }}
            >
              {makingPdf ? 'Making PDF…' : 'Make PDF'}
            </Button>
          )}
          {(job.permissions.edit || user.role === 'crew') && (
            <Button small variant="danger" disabled={none || !canDelete} onClick={() => setDialog('delete')}>
              Delete
            </Button>
          )}
        </div>
      )}

      {all.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No photos yet.</p>
      ) : (
        <ul
          className={cx('grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-6', selecting && 'touch-pan-y select-none')}
          aria-label="Photos"
          onPointerMove={onPointerMove}
        >
          {visible.map((p, i) => {
            const isSel = selected.has(p.id);
            const first = i === 0 || visible[i - 1].album !== p.album;
            const inSection = first ? visible.filter((x) => x.album === p.album) : [];
            const sectionOn = first && inSection.every((x) => selected.has(x.id));
            return (
              <Fragment key={p.id}>
                {first && (
                  <li className={cx('col-span-full flex items-center gap-2 border-b border-slate-200 pb-1', i > 0 && 'mt-4')} data-testid="album-section" data-album={p.album}>
                    <h3 className="text-sm font-semibold text-slate-800">{ALBUM_LABELS[p.album]}</h3>
                    <span className="text-xs text-slate-500">
                      {inSection.length} photo{inSection.length === 1 ? '' : 's'}
                    </span>
                    {selecting && (
                      <Button
                        small
                        variant="ghost"
                        className="ml-auto"
                        onClick={() =>
                          setSelected((s) => {
                            const n = new Set(s);
                            for (const x of inSection) {
                              if (sectionOn) n.delete(x.id);
                              else n.add(x.id);
                            }
                            return n;
                          })
                        }
                      >
                        {sectionOn ? 'Unselect' : 'Select'} {ALBUM_LABELS[p.album].toLowerCase()}
                      </Button>
                    )}
                  </li>
                )}
                <li className="relative">
                  <button
                    type="button"
                    data-photo-id={p.id}
                    data-testid="photo-thumb"
                    {...(selecting ? { role: 'checkbox', 'aria-checked': isSel } : {})}
                    aria-label={`Photo ${fmtDateTime(p.takenAt)}${p.caption ? `, ${p.caption}` : ''}`}
                    onPointerDown={(e) => onPointerDown(e, p.id)}
                    onClick={() => !selecting && openViewer(p.id)}
                    onKeyDown={(e) => {
                      if (selecting && (e.key === ' ' || e.key === 'Enter')) {
                        e.preventDefault();
                        toggle(p.id);
                      }
                    }}
                    className={cx('group relative block aspect-square w-full overflow-hidden rounded-lg bg-slate-200', isSel && 'ring-4 ring-brand-600')}
                  >
                    <img src={`/api/photos/${p.id}/thumb`} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
                    <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-left text-[10px] leading-tight text-white">
                      {fmtDateTime(p.takenAt)}
                      <br />
                      {fmtLocation(p.lat, p.lng)}
                    </span>
                    {p.originalPhotoId && <span className="absolute left-1 top-1 rounded bg-amber-400 px-1 text-[10px] font-semibold text-amber-950">Marked up</span>}
                    {selecting && (
                      <span className={cx('absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full border-2 text-xs', isSel ? 'border-white bg-brand-600 text-white' : 'border-white bg-black/30')}>
                        {isSel ? '✓' : ''}
                      </span>
                    )}
                  </button>
                </li>
              </Fragment>
            );
          })}
        </ul>
      )}
      {all.length > 0 && visible.length === 0 && <p className="text-center text-sm text-slate-500">No photos match these filters.</p>}

      <ShareLinksList job={job} />

      {dialog === 'copy' && (
        <CopyToJobDialog
          job={job}
          ids={selectedIds}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === 'share-link' && <ShareLinkDialog job={job} selectedIds={selecting ? selectedIds : []} onClose={() => setDialog(null)} />}
      {dialog === 'before-after' && <BeforeAfter photos={all} onClose={() => setDialog(null)} />}
      {madePdf && (
        <Modal
          title="PDF saved to Files"
          onClose={() => setMadePdf(null)}
          footer={
            <>
              <Button onClick={() => setMadePdf(null)}>Close</Button>
              <DownloadLink
                href={`/api/documents/${madePdf.doc.id}/file?download=1`}
                fileName={madePdf.doc.fileName}
                testId="photo-pdf-download"
                className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white"
              >
                Download
              </DownloadLink>
            </>
          }
        >
          <p className="text-sm text-slate-700" data-testid="photo-pdf-saved">
            “{madePdf.doc.fileName}” has {madePdf.count} photo{madePdf.count === 1 ? '' : 's'}, one per page. It’s in this job’s{' '}
            <Link to={`/jobs/${job.id}?tab=files`} className="font-medium underline" onClick={() => setMadePdf(null)}>
              Files
            </Link>
            .
          </p>
        </Modal>
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={`Delete ${selectedIds.length} photo${selectedIds.length === 1 ? '' : 's'}?`}
          message="The photos and their files are removed for good."
          confirmLabel="Delete"
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            if (await bulk({ action: 'delete' }, `Deleted ${selectedIds.length} photo${selectedIds.length === 1 ? '' : 's'}`)) {
              setSelected(new Set());
              setDialog(null);
            }
          }}
        />
      )}
      {viewerIndex >= 0 && (
        <PhotoViewer
          job={job}
          photos={visible}
          index={viewerIndex}
          onIndex={(i) => openViewer(visible[i].id)}
          onClose={closeViewer}
          onOpenPhoto={(id) => {
            setFilters({ album: '', tag: '', date: '', person: '' });
            openViewer(id);
          }}
        />
      )}
    </div>
  );
}

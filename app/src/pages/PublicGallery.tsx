import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { ALBUM_LABELS, type Album } from '../../../shared/constants';
import { fmtDateTime } from '../format';
import { Spinner } from '../components/ui';

interface Gallery {
  companyName: string;
  address: string;
  photos: { id: number; caption: string | null; takenAt: string; album: Album }[];
}

/** Read-only gallery opened from a share link. No login, no site password. */
export function PublicGallery() {
  const { token } = useParams();
  const q = useQuery({ queryKey: ['public', token], queryFn: () => api.get<Gallery>(`/api/public/share/${token}`), retry: false, refetchOnWindowFocus: true, staleTime: 0 });
  const [open, setOpen] = useState<number | null>(null);
  const base = `/api/public/share/${token}/photos`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (open === null || !q.data) return;
      if (e.key === 'Escape') setOpen(null);
      if (e.key === 'ArrowRight') setOpen(Math.min(open + 1, q.data.photos.length - 1));
      if (e.key === 'ArrowLeft') setOpen(Math.max(open - 1, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, q.data]);

  if (q.isLoading) return <Spinner />;
  if (q.error) {
    const inactive = q.error instanceof ApiError && q.error.status === 410;
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <p className="text-center text-lg font-medium text-slate-700" role="alert">
          {inactive ? 'This link is no longer active.' : 'This link does not exist.'}
        </p>
      </div>
    );
  }
  const g = q.data!;
  const current = open !== null ? g.photos[open] : null;
  return (
    <div className="mx-auto max-w-6xl p-4">
      <header className="mb-4">
        <p className="text-sm font-medium text-brand-800">{g.companyName}</p>
        <h1 className="text-xl font-semibold">{g.address}</h1>
        <p className="text-sm text-slate-500">
          {g.photos.length} photo{g.photos.length === 1 ? '' : 's'}
        </p>
      </header>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" aria-label="Shared photos">
        {g.photos.map((p, i) => (
          <li key={p.id}>
            <button type="button" onClick={() => setOpen(i)} data-testid="public-photo" className="block w-full overflow-hidden rounded-lg bg-slate-200 text-left">
              <img src={`${base}/${p.id}/thumb`} alt={p.caption || `Photo ${i + 1}`} loading="lazy" className="aspect-square w-full object-cover" />
              <span className="block truncate bg-white px-2 py-1 text-xs text-slate-600">
                {ALBUM_LABELS[p.album]} · {fmtDateTime(p.takenAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {current && open !== null && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white" role="dialog" aria-modal="true" aria-label="Photo">
          <div className="flex items-center px-3 py-2 text-sm">
            <span>
              {open + 1} / {g.photos.length}
            </span>
            <a href={`${base}/${current.id}/original`} className="ml-auto mr-2 rounded-lg px-3 py-1.5 hover:bg-white/10">
              Download
            </a>
            <button type="button" onClick={() => setOpen(null)} className="rounded-lg px-3 py-1.5 hover:bg-white/10">
              ✕ Close
            </button>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center">
            <img src={`${base}/${current.id}/display`} alt={current.caption || 'Photo'} className="max-h-full max-w-full object-contain" />
            <button type="button" aria-label="Previous photo" disabled={open === 0} onClick={() => setOpen(open - 1)} className="absolute left-2 rounded-full bg-black/50 px-3 py-2 text-xl disabled:opacity-30">
              ‹
            </button>
            <button
              type="button"
              aria-label="Next photo"
              disabled={open === g.photos.length - 1}
              onClick={() => setOpen(open + 1)}
              className="absolute right-2 rounded-full bg-black/50 px-3 py-2 text-xl disabled:opacity-30"
            >
              ›
            </button>
          </div>
          {current.caption && <p className="bg-slate-900 px-4 py-3 text-sm">{current.caption}</p>}
        </div>
      )}
    </div>
  );
}

import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { FeedPhoto } from '../types';
import { ALBUM_LABELS } from '../../../shared/constants';
import { fmtDateTime } from '../format';
import { ErrorBox, Spinner } from '../components/ui';

export function FeedPage() {
  const feed = useQuery({ queryKey: ['feed'], queryFn: () => api.get<FeedPhoto[]>('/api/feed'), refetchInterval: 60_000 });
  return (
    <div className="mx-auto max-w-6xl p-4">
      <h1 className="mb-1 text-xl font-semibold">Photos feed</h1>
      <p className="mb-4 text-sm text-slate-500">The latest photos from every job.</p>
      {feed.isLoading && <Spinner />}
      {feed.error && <ErrorBox error={feed.error} />}
      {feed.data?.length === 0 && <p className="text-sm text-slate-500">No photos yet.</p>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="Latest photos">
        {feed.data?.map((p) => (
          <li key={p.id}>
            <Link to={`/jobs/${p.jobId}?tab=photos&photo=${p.id}`} data-testid="feed-photo" className="block overflow-hidden rounded-xl border border-slate-200 bg-white hover:shadow">
              <img src={`/api/photos/${p.id}/thumb`} alt={p.caption || `Photo at ${p.address}`} loading="lazy" className="aspect-square w-full object-cover" />
              <div className="p-2 text-xs">
                <div className="truncate font-semibold text-slate-800">{p.homeownerName}</div>
                <div className="truncate text-slate-500">{p.address}</div>
                <div className="text-slate-500">
                  {ALBUM_LABELS[p.album]} · {p.takenByName} · {fmtDateTime(p.takenAt)}
                </div>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

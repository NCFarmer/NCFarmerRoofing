import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import type { DocumentItem, JobDetail } from '../types';
import { ALBUM_LABELS } from '../../../shared/constants';
import { fmtDateTime, fmtLocation } from '../format';
import { useSettings } from '../hooks';
import { usePhotos } from '../components/PhotosTab';
import { Button, ErrorBox, Spinner, inputClass, useToast } from '../components/ui';
import { DownloadLink, isAppleTouch, startDownload } from '../components/DownloadLink';

export function ReportBuilderPage() {
  const { id } = useParams();
  const jobId = Number(id);
  const qc = useQueryClient();
  const toast = useToast();
  const job = useQuery({ queryKey: ['job', jobId], queryFn: () => api.get<JobDetail>(`/api/jobs/${jobId}`) });
  const photos = usePhotos(jobId);
  const settings = useSettings();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [captions, setCaptions] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DocumentItem | null>(null);

  useEffect(() => {
    if (photos.data) {
      setCaptions((c) => {
        const next = { ...c };
        for (const p of photos.data) if (next[p.id] === undefined) next[p.id] = p.caption ?? '';
        return next;
      });
    }
  }, [photos.data]);

  if (job.isLoading || photos.isLoading) return <Spinner />;
  if (job.error || !job.data) return <ErrorBox error={job.error} />;
  const j = job.data;
  const list = photos.data ?? [];
  const ordered = list.filter((p) => picked.has(p.id));

  const generate = async () => {
    setBusy(true);
    setResult(null);
    try {
      const doc = await api.post<DocumentItem>(`/api/jobs/${jobId}/report`, {
        items: ordered.map((p) => ({ photoId: p.id, caption: captions[p.id] ?? '' })),
        tzOffset: new Date().getTimezoneOffset(),
      });
      setResult(doc);
      await qc.invalidateQueries({ queryKey: ['documents', jobId] });
      await qc.invalidateQueries({ queryKey: ['contact', j.contact.id] });
      // Start the download right away; the report is also saved to the job's Files.
      // (Not on iPhone: there a download opens a screen with no way back, so the Download button below is used.)
      if (isAppleTouch()) toast('Report saved to Files');
      else {
        startDownload(`/api/documents/${doc.id}/file?download=1`, doc.fileName);
        toast('Report downloaded and saved to Files');
      }
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">Photo report</h1>
      </div>
      <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm" aria-label="Report header">
        <div className="flex items-center gap-3">
          {settings.data?.logoUrl && <img src={settings.data.logoUrl} alt="Company logo" className="h-12 w-auto" />}
          <div>
            <div className="font-semibold">{settings.data?.companyName}</div>
            <div className="text-slate-500">{settings.data?.companyAddress}</div>
          </div>
        </div>
        <dl className="mt-3 grid grid-cols-1 gap-1 sm:grid-cols-2">
          <div>
            <dt className="inline text-slate-500">Homeowner: </dt>
            <dd className="inline">
              {j.contact.firstName} {j.contact.lastName}
            </dd>
          </div>
          <div>
            <dt className="inline text-slate-500">Address: </dt>
            <dd className="inline">{j.property.address}</dd>
          </div>
          <div>
            <dt className="inline text-slate-500">Claim number: </dt>
            <dd className="inline">{j.claimNumber || '—'}</dd>
          </div>
          <div>
            <dt className="inline text-slate-500">Date: </dt>
            <dd className="inline">{new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</dd>
          </div>
        </dl>
      </section>

      <div className="flex items-center gap-2">
        <span className="mr-auto text-sm text-slate-600" data-testid="report-picked">
          {picked.size} of {list.length} photos picked
        </span>
        <Button variant="primary" disabled={!picked.size || busy || !j.permissions.share} onClick={() => void generate()}>
          {busy ? 'Building PDF…' : 'Generate PDF'}
        </Button>
      </div>
      {result && (
        <p role="status" className="rounded-lg bg-brand-50 p-3 text-sm text-brand-900">
          Saved to Files as “{result.fileName}”.{' '}
          <DownloadLink className="font-semibold underline" href={`/api/documents/${result.id}/file?download=1`} fileName={result.fileName}>
            {isAppleTouch() ? 'Download' : 'Download again'}
          </DownloadLink>
        </p>
      )}

      {list.length === 0 && <p className="text-sm text-slate-500">This job has no photos yet.</p>}
      <ul className="flex flex-col gap-2" aria-label="Report photos">
        {list.map((p) => (
          <li key={p.id} data-testid="report-photo" className="flex gap-3 rounded-xl border border-slate-200 bg-white p-2">
            <label className="flex shrink-0 cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                aria-label={`Include photo ${fmtDateTime(p.takenAt)}`}
                className="mt-1 h-5 w-5"
                checked={picked.has(p.id)}
                onChange={(e) => {
                  const n = new Set(picked);
                  if (e.target.checked) n.add(p.id);
                  else n.delete(p.id);
                  setPicked(n);
                }}
              />
              <img src={`/api/photos/${p.id}/thumb`} alt="" className="h-20 w-20 rounded-lg object-cover" />
            </label>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="text-xs text-slate-500">
                {ALBUM_LABELS[p.album]} · {fmtDateTime(p.takenAt)} · {fmtLocation(p.lat, p.lng)}
              </div>
              <input aria-label="Report caption" placeholder="Caption for the report" className={inputClass} value={captions[p.id] ?? ''} onChange={(e) => setCaptions({ ...captions, [p.id]: e.target.value })} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

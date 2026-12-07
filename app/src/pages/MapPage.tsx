import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useSession } from '../session';
import { geocode, loadGoogleMaps } from '../maps';
import { directionsUrl, fmtMoney } from '../format';
import { JOB_TYPE_LABELS, STAGE_LABELS, mapStatus, type MapStatus, type Stage } from '../../../shared/constants';
import { Badge, ErrorBox, Spinner, cx } from '../components/ui';

interface MapEntry {
  propertyId: number;
  contactId: number;
  homeownerName: string;
  address: string;
  lat: number | null;
  lng: number | null;
  repName: string;
  stormTag: string | null;
  jobs: { id: number; stage: Stage; jobType: 'insurance' | 'retail'; totalValueCents: number | null }[];
}

export const MAP_COLORS: Record<MapStatus, string> = { built: '#16a34a', open: '#2563eb', warm: '#f97316', closed: '#94a3b8' };
const STATUS_LABELS: Record<MapStatus, string> = {
  built: 'Build complete or later',
  open: 'In progress',
  warm: 'Warm lead (follow up soon)',
  closed: 'Closed (denied / lost)',
};
// Raleigh, used only when no house has a location yet.
const DEFAULT_CENTER = { lat: 35.7796, lng: -78.6382 };

export function MapPage() {
  const { mapsKey } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['map'], queryFn: () => api.get<MapEntry[]>('/api/map'), enabled: !!mapsKey });
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const markers = useRef(new Map<number, google.maps.Marker>());
  const fitted = useRef(false);
  const [found, setFound] = useState<Record<number, { lat: number; lng: number } | null>>({});
  const [selected, setSelected] = useState<number | null>(null);
  // Closed houses (denied / lost) stay off the map until asked for.
  const [showClosed, setShowClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const lookingUp = useRef(new Set<number>()); // houses already being looked up, so a refresh doesn't repeat them

  // Each house with the location to show it at (saved, or looked up on this visit).
  const allHouses = useMemo(
    () =>
      (q.data ?? []).map((h) => {
        const pos = h.lat !== null && h.lng !== null ? { lat: h.lat, lng: h.lng } : (found[h.propertyId] ?? null);
        return { ...h, pos, status: mapStatus(h.jobs.map((j) => j.stage)) };
      }),
    [q.data, found],
  );
  const houses = useMemo(() => (showClosed ? allHouses : allHouses.filter((h) => h.status !== 'closed')), [allHouses, showClosed]);
  const waiting = allHouses.filter((h) => !h.pos && !(h.propertyId in found)).length;
  const notFound = houses.filter((h) => !h.pos && h.propertyId in found);
  const counts = { built: 0, open: 0, warm: 0, closed: 0 } as Record<MapStatus, number>;
  for (const h of allHouses) counts[h.status]++;

  // Create the map once.
  useEffect(() => {
    if (!mapsKey || !mapEl.current || mapRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        const maps = await loadGoogleMaps(mapsKey);
        const { Map } = (await maps.importLibrary('maps')) as google.maps.MapsLibrary;
        if (cancelled || !mapEl.current) return;
        mapRef.current = new Map(mapEl.current, {
          center: DEFAULT_CENTER,
          zoom: 9,
          mapTypeControl: true,
          streetViewControl: false,
          fullscreenControl: true,
          gestureHandling: 'greedy',
        });
        setReady(true);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mapsKey, q.isSuccess]);

  // Look up houses that have no saved location yet, one at a time, and save what's found.
  useEffect(() => {
    if (!mapsKey || !q.data) return;
    const todo = q.data.filter((h) => (h.lat === null || h.lng === null) && !(h.propertyId in found) && !lookingUp.current.has(h.propertyId));
    if (!todo.length) return;
    for (const h of todo) lookingUp.current.add(h.propertyId);
    let cancelled = false;
    (async () => {
      for (const h of todo) {
        if (cancelled) {
          lookingUp.current.delete(h.propertyId);
          continue;
        }
        const pos = await geocode(mapsKey, h.address).catch(() => null);
        setFound((f) => ({ ...f, [h.propertyId]: pos }));
        if (pos) void api.patch(`/api/properties/${h.propertyId}/location`, pos).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 150)); // stay well under Google's rate limit
      }
      void qc.invalidateQueries({ queryKey: ['contact'] });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsKey, q.data]);

  // Draw a marker per house; keep them in step with the data.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const seen = new Set<number>();
    for (const h of houses) {
      if (!h.pos) continue;
      seen.add(h.propertyId);
      const icon: google.maps.Symbol = {
        path: google.maps.SymbolPath.CIRCLE,
        scale: 9,
        fillColor: MAP_COLORS[h.status],
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2,
      };
      const title = `${h.homeownerName}, ${h.address} (${STATUS_LABELS[h.status]})`;
      const existing = markers.current.get(h.propertyId);
      if (existing) {
        existing.setOptions({ position: h.pos, icon, title });
      } else {
        const m = new google.maps.Marker({ position: h.pos, map, icon, title });
        m.addListener('click', () => setSelected(h.propertyId));
        markers.current.set(h.propertyId, m);
      }
    }
    for (const [id, m] of markers.current) {
      if (!seen.has(id)) {
        m.setMap(null);
        markers.current.delete(id);
      }
    }
    // Zoom to fit every house once all known locations are in.
    if (!fitted.current && waiting === 0) {
      const placed = houses.filter((h) => h.pos);
      if (placed.length === 1) {
        map.setCenter(placed[0].pos!);
        map.setZoom(16);
      } else if (placed.length > 1) {
        const b = new google.maps.LatLngBounds();
        for (const h of placed) b.extend(h.pos!);
        map.fitBounds(b, 40);
      }
      fitted.current = true;
    }
  }, [ready, houses, waiting]);

  const focus = (propertyId: number) => {
    setSelected(propertyId);
    const h = houses.find((x) => x.propertyId === propertyId);
    if (h?.pos && mapRef.current) {
      mapRef.current.panTo(h.pos);
      if ((mapRef.current.getZoom() ?? 0) < 15) mapRef.current.setZoom(16);
    }
    mapEl.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  if (!mapsKey) return <div className="p-6 text-sm text-slate-600">The jobs map needs a Google Maps key. See section 6a of the README.</div>;
  if (q.error) return <ErrorBox error={q.error} />;
  const current = houses.find((h) => h.propertyId === selected) ?? null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="mr-auto text-xl font-semibold">Map</h1>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Legend">
          {(['built', 'open', 'warm'] as const).map((s) => (
            <li key={s} className="flex items-center gap-1.5" data-testid={`legend-${s}`}>
              <span aria-hidden className="h-3 w-3 rounded-full ring-2 ring-white" style={{ background: MAP_COLORS[s] }} />
              <span className="text-slate-700">{STATUS_LABELS[s]}</span>
              <span className="text-slate-500">({counts[s]})</span>
            </li>
          ))}
          <li data-testid="legend-closed">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" className="h-4 w-4" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
              <span aria-hidden className="h-3 w-3 rounded-full ring-2 ring-white" style={{ background: MAP_COLORS.closed }} />
              <span className="text-slate-700">Show closed (denied / lost)</span>
              <span className="text-slate-500">({counts.closed})</span>
            </label>
          </li>
        </ul>
      </div>
      {waiting > 0 && (
        <p role="status" className="text-sm text-slate-500">
          Finding {waiting} address{waiting === 1 ? '' : 'es'} on the map…
        </p>
      )}
      {error && <ErrorBox error={new Error(error)} />}

      <div className="relative h-[60dvh] min-h-80 overflow-hidden rounded-2xl border border-slate-200 bg-slate-200">
        <div ref={mapEl} className="absolute inset-0" data-testid="jobs-map" aria-label="Map of all jobs" role="region" />
        {(q.isLoading || !ready) && !error && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner label="Loading map…" />
          </div>
        )}
        {current && (
          <section
            aria-label="Selected house"
            className="absolute inset-x-2 bottom-2 max-h-[70%] overflow-y-auto rounded-xl bg-white p-3 shadow-lg sm:left-auto sm:right-2 sm:top-2 sm:bottom-auto sm:w-80"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Link to={`/contacts/${current.contactId}`} className="font-semibold hover:underline">
                  {current.homeownerName}
                </Link>
                <p className="text-sm text-slate-600">{current.address}</p>
                <p className="text-xs text-slate-500">Rep: {current.repName}</p>
              </div>
              <button type="button" aria-label="Close" onClick={() => setSelected(null)} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100">
                ✕
              </button>
            </div>
            <ul className="mt-2 flex flex-col gap-1.5">
              {current.jobs.map((j) => (
                <li key={j.id}>
                  <Link to={`/jobs/${j.id}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-2 text-sm hover:bg-slate-50">
                    <span className="font-medium">Job #{j.id}</span>
                    <Badge tone={mapStatus([j.stage]) === 'built' ? 'green' : mapStatus([j.stage]) === 'closed' ? 'slate' : mapStatus([j.stage]) === 'warm' ? 'amber' : 'blue'}>{j.stage === 'denied' ? 'Closed: denied' : STAGE_LABELS[j.stage]}</Badge>
                    <span className="text-slate-500">{JOB_TYPE_LABELS[j.jobType]}</span>
                    {j.totalValueCents !== null && <span className="font-medium">{fmtMoney(j.totalValueCents)}</span>}
                    <span className="ml-auto text-brand-800">Open ›</span>
                  </Link>
                </li>
              ))}
            </ul>
            <a href={directionsUrl(current.address)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm font-medium text-brand-800 underline">
              Directions
            </a>
          </section>
        )}
      </div>

      {notFound.length > 0 && (
        <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {notFound.length} address{notFound.length === 1 ? '' : 'es'} couldn't be found on the map: {notFound.map((h) => h.address).join('; ')}. Check the spelling on the contact page.
        </p>
      )}

      <section aria-label="Houses on the map">
        <h2 className="mb-2 text-sm font-semibold text-slate-700">
          {houses.length} house{houses.length === 1 ? '' : 's'}
        </h2>
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {houses.map((h) => (
            <li key={h.propertyId}>
              <button
                type="button"
                data-testid="map-house"
                data-status={h.status}
                onClick={() => focus(h.propertyId)}
                className={cx('flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-slate-50', selected === h.propertyId && 'bg-brand-50')}
              >
                <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ background: MAP_COLORS[h.status] }} />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{h.homeownerName}</span>
                  <span className="block truncate text-slate-500">{h.address}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-500">{STATUS_LABELS[h.status]}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

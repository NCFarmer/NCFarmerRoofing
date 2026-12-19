import { useEffect, useRef, useState } from 'react';
import { useSession } from '../session';
import { geocode, loadGoogleMaps } from '../maps';
import { measureRoof, type RoofMeasurement } from '../roofMeasure';
import { StreetInput } from '../components/MapsWidgets';
import { Button, Field, Segmented, cx, inputNarrow } from '../components/ui';

/**
 * Roof measure (test tool): type an address, confirm the pin is on the right house,
 * see Google's aerial measurements, close. Nothing is saved to a contact or job.
 */
type Step = 'address' | 'confirm' | 'result';
const WASTE = ['0', '10', '15'] as const;
type Waste = (typeof WASTE)[number];

const fmt = (n: number, digits = 0) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function MeasurePage() {
  const { mapsKey } = useSession();
  const [step, setStep] = useState<Step>('address');
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const [finding, setFinding] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roof, setRoof] = useState<RoofMeasurement | null>(null);
  const [waste, setWaste] = useState<Waste>('10');
  const [known, setKnown] = useState('');

  const close = () => {
    setStep('address');
    setAddress('');
    setPin(null);
    setRoof(null);
    setError(null);
    setKnown('');
  };

  const find = async () => {
    setError(null);
    if (pin) return setStep('confirm');
    if (address.trim().length < 6) return setError('Type the full address, then pick it from the list.');
    setFinding(true);
    const pos = mapsKey ? await geocode(mapsKey, address) : null;
    setFinding(false);
    if (!pos) return setError('That address couldn’t be found. Check it, or pick it from the suggestions.');
    setPin(pos);
    setStep('confirm');
  };

  const measure = async () => {
    if (!mapsKey || !pin) return;
    setError(null);
    setMeasuring(true);
    try {
      setRoof(await measureRoof(pin));
      setStep('result');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMeasuring(false);
    }
  };

  if (!mapsKey)
    return (
      <div className="p-4">
        <h1 className="text-xl font-semibold">Roof measure</h1>
        <p className="mt-2 text-slate-600">This needs a Google Maps key (GOOGLE_MAPS_API_KEY).</p>
      </div>
    );

  const wastePct = Number(waste);
  const squares = roof ? (roof.areaSqft * (1 + wastePct / 100)) / 100 : 0;
  const knownSq = Number(known.replace(/[^\d.]/g, ''));
  const diffPct = roof && knownSq > 0 ? ((squares - knownSq) / knownSq) * 100 : null;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Roof measure</h1>
        {step !== 'address' && (
          <Button onClick={close} data-testid="measure-close">
            Close
          </Button>
        )}
      </div>
      <p className="-mt-2 text-sm text-slate-500">Test tool: measurements come from Google aerial imagery and aren’t saved anywhere.</p>

      {step === 'address' && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <Field label="Address">
            {(id) => (
              <StreetInput
                id={id}
                value={address}
                onChange={(v) => {
                  setAddress(v);
                  setPin(null);
                }}
                onPick={(a) => {
                  setAddress([a.street, a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '));
                  setPin(a.lat !== null && a.lng !== null ? { lat: a.lat, lng: a.lng } : null);
                }}
              />
            )}
          </Field>
          <div>
            <Button type="submit" variant="primary" disabled={finding}>
              {finding ? 'Finding…' : 'Find house'}
            </Button>
          </div>
        </form>
      )}

      {step !== 'address' && pin && (
        <>
          <div className="text-sm font-medium text-slate-800" data-testid="measure-address">
            {address}
          </div>
          <PinMap pin={pin} onMove={step === 'confirm' ? setPin : undefined} roof={step === 'result' ? roof : null} />
        </>
      )}

      {step === 'confirm' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-slate-600">Is the pin on the right house? If not, drag it onto the middle of the roof.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void measure()} disabled={measuring} data-testid="measure-confirm">
              {measuring ? 'Measuring…' : 'Yes, measure this roof'}
            </Button>
            <Button onClick={() => setStep('address')}>Change address</Button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}

      {step === 'result' && roof && (
        <div className="flex flex-col gap-4" data-testid="measure-result">
          {roof.offsetFt > 40 && (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Google’s building is {fmt(roof.offsetFt)} ft from the pin, so it may have measured a different building. Close and move the pin onto the roof.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Roof area" value={`${fmt(roof.areaSqft)} sq ft`} testId="measure-area" />
            <Stat label={`Squares (+${waste}% waste)`} value={fmt(squares, 1)} testId="measure-squares" />
            <Stat label="Main pitch" value={`${roof.mainPitch12}/12`} testId="measure-pitch" />
            <Stat label="Roof facets" value={String(roof.facets.length)} testId="measure-facets" />
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium text-slate-700">Waste</span>
              <Segmented label="Waste" value={waste} onChange={setWaste} options={WASTE.map((w) => ({ value: w, label: `${w}%` }))} />
            </div>
            <Field label="Actual squares (to check accuracy)">
              {(id) => (
                <input id={id} inputMode="decimal" className={cx(inputNarrow, 'w-32')} value={known} onChange={(e) => setKnown(e.target.value)} placeholder="e.g. 28.3" />
              )}
            </Field>
            {diffPct !== null && (
              <div className={cx('pb-2 text-sm font-semibold', Math.abs(diffPct) <= 5 ? 'text-green-700' : Math.abs(diffPct) <= 10 ? 'text-amber-700' : 'text-red-700')} data-testid="measure-diff">
                {diffPct > 0 ? '+' : ''}
                {fmt(diffPct, 1)}% vs actual
              </div>
            )}
          </div>

          <div className="text-xs text-slate-500">
            Footprint from above: {roof.groundSqft ? `${fmt(roof.groundSqft)} sq ft` : 'n/a'} · Imagery: {roof.imageryDate ?? 'date unknown'}
            {roof.imageryQuality ? ` · ${roof.imageryQuality.toLowerCase()} quality` : ''}
          </div>

          <details className="rounded-xl border border-slate-200 bg-white">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Each roof facet ({roof.facets.length})</summary>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="px-3 py-1">#</th>
                  <th className="px-3 py-1">Faces</th>
                  <th className="px-3 py-1">Pitch</th>
                  <th className="px-3 py-1 text-right">Area</th>
                </tr>
              </thead>
              <tbody>
                {roof.facets.map((f) => (
                  <tr key={f.n} className="border-t border-slate-100">
                    <td className="px-3 py-1">{f.n}</td>
                    <td className="px-3 py-1">{f.direction}</td>
                    <td className="px-3 py-1">
                      {f.pitch12}/12 <span className="text-slate-400">({fmt(f.pitchDegrees, 0)}°)</span>
                    </td>
                    <td className="px-3 py-1 text-right">{fmt(f.areaSqft)} sq ft</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          <p className="text-xs text-slate-500">
            Google measures the roof surface it can see from above. Porch roofs, small dormers, and roofs under trees are often missed or merged, and
            the main pitch is the pitch of the largest facet.
          </p>
          <div>
            <Button onClick={close}>Close</Button>
          </div>
        </div>
      )}
      {step === 'address' && <p className="text-xs text-slate-400">Uses Google Solar API roof data. Try houses you’ve already measured to see how close it gets.</p>}
    </div>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="text-xl font-semibold text-slate-900" data-testid={testId}>
        {value}
      </div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}

/** Satellite map with the pin (draggable while confirming) and, after measuring, Google's building outline and facet numbers. */
function PinMap({ pin, onMove, roof }: { pin: { lat: number; lng: number }; onMove?: (p: { lat: number; lng: number }) => void; roof: RoofMeasurement | null }) {
  const { mapsKey } = useSession();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<google.maps.Map | null>(null);
  const marker = useRef<google.maps.Marker | null>(null);
  const overlays = useRef<{ setMap: (m: null) => void }[]>([]);
  const moveRef = useRef(onMove);
  moveRef.current = onMove;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!mapsKey) return;
    let cancelled = false;
    void (async () => {
      try {
        const maps = await loadGoogleMaps(mapsKey);
        const { Map } = (await maps.importLibrary('maps')) as google.maps.MapsLibrary;
        if (cancelled || !el.current) return;
        if (!map.current) {
          map.current = new Map(el.current, { center: pin, zoom: 20, mapTypeId: 'satellite', tilt: 0, disableDefaultUI: true, zoomControl: true, fullscreenControl: true, gestureHandling: 'greedy' });
          marker.current = new maps.Marker({ position: pin, map: map.current });
          marker.current.addListener('dragend', () => {
            const p = marker.current?.getPosition();
            if (p) moveRef.current?.({ lat: p.lat(), lng: p.lng() });
          });
        }
        marker.current?.setDraggable(!!onMove);
        overlays.current.forEach((o) => o.setMap(null));
        overlays.current = [];
        if (roof?.buildingBox) {
          const rect = new maps.Rectangle({ bounds: roof.buildingBox, map: map.current, strokeColor: '#facc15', strokeWeight: 2, fillOpacity: 0, clickable: false });
          overlays.current.push(rect);
          map.current.fitBounds(roof.buildingBox, 40);
        }
        for (const f of roof?.facets ?? []) {
          if (!f.center) continue;
          overlays.current.push(
            new maps.Marker({
              position: f.center,
              map: map.current,
              label: { text: String(f.n), color: '#111827', fontSize: '11px', fontWeight: '700' },
              icon: { path: maps.SymbolPath.CIRCLE, scale: 9, fillColor: '#facc15', fillOpacity: 0.95, strokeColor: '#111827', strokeWeight: 1 },
              clickable: false,
            }),
          );
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsKey, roof, !!onMove]);

  return (
    <div className="relative h-72 overflow-hidden rounded-xl bg-slate-200 sm:h-96" data-testid="measure-map">
      <div ref={el} className="absolute inset-0" role="img" aria-label="Satellite view of the house" />
      {failed && <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-600">The satellite map couldn’t load.</div>}
    </div>
  );
}

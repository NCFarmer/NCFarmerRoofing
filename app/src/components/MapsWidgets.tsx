import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import { useSession } from '../session';
import { addressSuggestions, geocode, loadGoogleMaps, type PickedAddress, type Suggestion } from '../maps';
import { cx, inputClass } from './ui';

/**
 * Street input that suggests full addresses as you type (when a Google Maps key is set).
 * Picking one fills street, city, state, ZIP and the house's coordinates.
 * Without a key it is a plain text input.
 */
export function StreetInput({
  id,
  value,
  onChange,
  onPick,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  onPick: (a: PickedAddress) => void;
  invalid?: boolean;
}) {
  const { mapsKey } = useSession();
  const listId = useId();
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const session = useRef<{ token: unknown }>({ token: null });
  const typed = useRef(false);

  useEffect(() => {
    if (!mapsKey || !typed.current || value.trim().length < 4) {
      setItems([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const list = await addressSuggestions(mapsKey, value.trim(), session.current);
        if (!cancelled) {
          setItems(list.slice(0, 5));
          setActive(-1);
          setOpen(true);
        }
      } catch {
        if (!cancelled) setItems([]); // no connection or quota: the field keeps working as plain text
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value, mapsKey]);

  const pick = async (s: Suggestion) => {
    setOpen(false);
    setItems([]);
    typed.current = false;
    try {
      onPick(await s.pick());
    } catch {
      /* keep what was typed */
    }
  };

  const showList = open && items.length > 0;
  return (
    <div className="relative">
      <input
        id={id}
        className={inputClass}
        value={value}
        autoComplete={mapsKey ? 'off' : 'street-address'}
        aria-invalid={invalid}
        role={mapsKey ? 'combobox' : undefined}
        aria-autocomplete={mapsKey ? 'list' : undefined}
        aria-expanded={mapsKey ? showList : undefined}
        aria-controls={mapsKey ? listId : undefined}
        placeholder={mapsKey ? 'Start typing the address' : undefined}
        onChange={(e) => {
          typed.current = true;
          onChange(e.target.value);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!showList) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, items.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && active >= 0) {
            e.preventDefault();
            void pick(items[active]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {showList && (
        <ul id={listId} role="listbox" aria-label="Address suggestions" className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
          {items.map((s, i) => (
            <li
              key={s.text + i}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pick(s)}
              className={cx('cursor-pointer px-3 py-2 text-sm', i === active ? 'bg-brand-50' : 'hover:bg-slate-50')}
            >
              {s.text}
            </li>
          ))}
          <li aria-hidden className="px-3 py-1 text-right text-[10px] text-slate-400">
            Powered by Google
          </li>
        </ul>
      )}
    </div>
  );
}

/**
 * Satellite view of the house. Uses saved coordinates when there are some; otherwise
 * looks the address up (and saves the result when the person may edit the property).
 * Renders nothing when no Google Maps key is set.
 */
export function SatelliteView({
  address,
  lat,
  lng,
  propertyId,
  canSave,
  className,
  onLocated,
}: {
  address: string;
  lat: number | null;
  lng: number | null;
  propertyId?: number;
  canSave?: boolean;
  className?: string;
  onLocated?: () => void;
}) {
  const { mapsKey } = useSession();
  const el = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading');

  useEffect(() => {
    if (!mapsKey) return;
    let cancelled = false;
    setStatus('loading');
    const t = setTimeout(
      async () => {
        try {
          let pos = lat !== null && lng !== null ? { lat, lng } : null;
          if (!pos) {
            pos = await geocode(mapsKey, address);
            if (pos && propertyId && canSave) {
              void api.patch(`/api/properties/${propertyId}/location`, pos).then(() => onLocated?.(), () => undefined);
            }
          }
          if (cancelled) return;
          if (!pos) return setStatus('not-found');
          const maps = await loadGoogleMaps(mapsKey);
          const { Map } = (await maps.importLibrary('maps')) as google.maps.MapsLibrary;
          if (cancelled || !el.current) return;
          const map = new Map(el.current, {
            center: pos,
            zoom: 20,
            mapTypeId: 'hybrid',
            tilt: 0,
            disableDefaultUI: true,
            zoomControl: true,
            fullscreenControl: true,
            gestureHandling: 'cooperative',
          });
          new maps.Marker({ position: pos, map });
          el.current.dataset.center = `${pos.lat.toFixed(5)},${pos.lng.toFixed(5)}`;
          setStatus('ready');
        } catch {
          if (!cancelled) setStatus('error');
        }
      },
      // Addresses still being typed are looked up only once typing pauses.
      lat === null ? 600 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapsKey, address, lat, lng]);

  if (!mapsKey) return null;
  return (
    <div className={cx('relative overflow-hidden rounded-xl bg-slate-200', className ?? 'h-56')} data-testid="satellite-view" data-status={status}>
      <div ref={el} className="absolute inset-0" aria-label={`Satellite view of ${address}`} role="img" />
      {status !== 'ready' && (
        <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-slate-600">
          {status === 'loading' && 'Loading satellite view…'}
          {status === 'not-found' && 'Google Maps could not find this address.'}
          {status === 'error' && 'The satellite view could not load. Check the connection.'}
        </p>
      )}
    </div>
  );
}

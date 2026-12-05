/*
 * Google Maps Platform, loaded only when the server has a GOOGLE_MAPS_API_KEY.
 * Uses Places API (New) for address suggestions, Maps JavaScript API for the
 * satellite view, and the Geocoding API for addresses typed by hand.
 */

let loading: Promise<typeof google.maps> | null = null;

export function loadGoogleMaps(key: string): Promise<typeof google.maps> {
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const cb = '__crmMapsReady';
    (window as unknown as Record<string, () => void>)[cb] = () => resolve(google.maps);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=${cb}`;
    s.async = true;
    s.onerror = () => {
      loading = null;
      reject(new Error('Google Maps could not be loaded. Check the connection.'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export interface PickedAddress {
  street: string;
  city: string;
  state: string;
  zip: string;
  lat: number | null;
  lng: number | null;
}

export interface Suggestion {
  text: string;
  pick: () => Promise<PickedAddress>;
}

/** One session token per typing session keeps Google's billing at one "session" per address picked. */
export async function addressSuggestions(key: string, input: string, session: { token: unknown }): Promise<Suggestion[]> {
  const maps = await loadGoogleMaps(key);
  const places = (await maps.importLibrary('places')) as google.maps.PlacesLibrary;
  session.token ??= new places.AutocompleteSessionToken();
  const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
    input,
    sessionToken: session.token as google.maps.places.AutocompleteSessionToken,
    includedRegionCodes: ['us'],
    includedPrimaryTypes: ['street_address', 'premise', 'subpremise'],
  });
  return suggestions
    .map((s) => s.placePrediction)
    .filter((p): p is google.maps.places.PlacePrediction => !!p)
    .map((p) => ({
      text: p.text.text,
      pick: async () => {
        const place = p.toPlace();
        await place.fetchFields({ fields: ['addressComponents', 'location'] });
        session.token = null; // the session ends when an address is picked
        return fromComponents(place.addressComponents ?? [], place.location ?? null);
      },
    }));
}

function fromComponents(parts: google.maps.places.AddressComponent[], location: google.maps.LatLng | null): PickedAddress {
  const get = (type: string, short = false) => {
    const c = parts.find((x) => x.types.includes(type));
    return (short ? c?.shortText : c?.longText) ?? '';
  };
  return {
    street: [get('street_number'), get('route', true)].filter(Boolean).join(' '),
    city: get('locality') || get('sublocality') || get('postal_town') || get('administrative_area_level_3'),
    state: get('administrative_area_level_1', true),
    zip: get('postal_code'),
    lat: location ? location.lat() : null,
    lng: location ? location.lng() : null,
  };
}

export async function geocode(key: string, address: string): Promise<{ lat: number; lng: number } | null> {
  const maps = await loadGoogleMaps(key);
  const { Geocoder } = (await maps.importLibrary('geocoding')) as google.maps.GeocodingLibrary;
  try {
    const { results } = await new Geocoder().geocode({ address, region: 'us' });
    const loc = results[0]?.geometry.location;
    return loc ? { lat: loc.lat(), lng: loc.lng() } : null;
  } catch {
    return null; // ZERO_RESULTS and friends: the address couldn't be found
  }
}

import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context';
import { currentUser } from '../auth';
import { badRequest, forbidden, HttpError } from '../lib/http';
import { siteOrigin } from './email';

/**
 * Roof measure test tool: asks Google's Solar API (buildingInsights:findClosest) about the
 * building nearest a pin. Uses SOLAR_API_KEY when set (a server-only key); otherwise the Google Maps
 * key, sent with this site's address because that key is limited to the CRM's websites. Nothing is saved.
 */
export function roofMeasureRoutes(app: FastifyInstance, { config }: Ctx) {
  app.get('/api/roof-measure', async (req) => {
    const me = currentUser(req);
    if (me.role === 'crew' || !config.roofMeasure) throw forbidden();
    const q = req.query as { lat?: string; lng?: string };
    const lat = Number(q.lat);
    const lng = Number(q.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw badRequest('Pick the house on the map first.');
    const key = config.solarApiKey ?? config.googleMapsApiKey;
    if (!key) throw new HttpError(400, 'The Solar API key isn’t set up yet (SOLAR_API_KEY in .env).', { code: 'solar_not_configured' });
    // The Maps key only works from the CRM's own websites, so say which one is asking.
    const headers: Record<string, string> = config.solarApiKey ? {} : { Referer: `${siteOrigin(req)}/` };
    const url = `https://solar.googleapis.com/v1/buildingInsights:findClosest?location.latitude=${lat.toFixed(7)}&location.longitude=${lng.toFixed(7)}&requiredQuality=LOW&key=${encodeURIComponent(key)}`;
    let res: Response;
    try {
      res = await fetch(url, { headers });
    } catch {
      throw new HttpError(502, 'Could not reach Google. Check the connection and try again.', { code: 'solar_unreachable' });
    }
    const body = (await res.json().catch(() => null)) as { error?: { status?: string; message?: string } } | null;
    if (res.ok && body) return body;
    const status = body?.error?.status;
    if (res.status === 404 || status === 'NOT_FOUND')
      throw new HttpError(404, 'Google has no roof data for this spot. Try moving the pin onto the middle of the roof.', { code: 'solar_no_data' });
    if (res.status === 403 || status === 'PERMISSION_DENIED')
      throw new HttpError(502, 'Google refused the Solar API key. Check the Solar API is enabled in the same Google Cloud project as the key, and the key is allowed to use it.', { code: 'solar_denied' });
    throw new HttpError(502, `Google answered with an error: ${body?.error?.message ?? res.status}`, { code: 'solar_error' });
  });
}

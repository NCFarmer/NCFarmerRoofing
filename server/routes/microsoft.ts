import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context';
import { currentUser } from '../auth';
import { HttpError } from '../lib/http';
import { connectedAccount, disconnect, finishConnect, startConnect, takePending } from '../lib/microsoft';
import { siteOrigin } from './email';

/** Only paths inside the app, never another site. */
const safeReturn = (raw: unknown) => {
  const s = String(raw ?? '/');
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/api/') ? s : '/';
};

const withParams = (path: string, params: Record<string, string>) => {
  const u = new URL(path, 'http://x');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return `${u.pathname}${u.search}`;
};

export function microsoftRoutes(app: FastifyInstance, { db, config }: Ctx) {
  const cfg = () => {
    if (!config.microsoft) throw new HttpError(400, 'Outlook isn’t connected to the CRM yet (README section 6c).', { code: 'outlook_not_configured' });
    return config.microsoft;
  };

  app.get('/api/microsoft/status', async (req) => {
    const me = currentUser(req);
    const acct = config.microsoft ? connectedAccount(db, me.id) : null;
    return { available: !!config.microsoft, email: acct?.email ?? null, connectedAt: acct?.updatedAt ?? null };
  });

  // Starts "Connect Outlook": off to Microsoft's sign-in page, which comes back to /callback.
  app.get('/api/microsoft/connect', async (req, reply) => {
    const me = currentUser(req);
    const returnTo = safeReturn((req.query as { return?: string }).return);
    return reply.redirect(startConnect(cfg(), me.id, `${siteOrigin(req)}/api/microsoft/callback`, returnTo));
  });

  app.get('/api/microsoft/callback', async (req, reply) => {
    const me = currentUser(req);
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    const p = q.state ? takePending(q.state, me.id) : null;
    const back = p?.returnTo ?? '/';
    if (q.error) {
      // e.g. the person pressed Cancel, or an admin hasn't allowed the app yet.
      const why = q.error === 'access_denied' ? 'Connecting Outlook was cancelled.' : `Microsoft said: ${(q.error_description ?? q.error).split(/\r?\n/)[0]}`;
      return reply.redirect(withParams(back, { outlook: 'error', message: why }));
    }
    if (!p || !q.code) return reply.redirect(withParams(back, { outlook: 'error', message: 'That sign-in link has expired. Try Connect Outlook again.' }));
    try {
      const email = await finishConnect(db, cfg(), p, q.code);
      return reply.redirect(withParams(back, { outlook: 'connected', email }));
    } catch (err) {
      return reply.redirect(withParams(back, { outlook: 'error', message: (err as Error).message }));
    }
  });

  app.post('/api/microsoft/disconnect', async (req) => {
    const me = currentUser(req);
    disconnect(db, me.id);
    return { ok: true };
  });
}

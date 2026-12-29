import Fastify, { type FastifyError } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './db';
import { LocalDiskStorage, type FileStorage } from './storage';
import { registerAuth } from './auth';
import { HttpError } from './lib/http';
import type { AppConfig, Ctx } from './context';
import { userRoutes } from './routes/users';
import { contactRoutes } from './routes/contacts';
import { jobRoutes } from './routes/jobs';
import { photoRoutes } from './routes/photos';
import { documentRoutes } from './routes/documents';
import { shareRoutes } from './routes/share';
import { settingsRoutes } from './routes/settings';
import { importRoutes } from './routes/import';
import { revenueRoutes } from './routes/revenue';
import { mapRoutes } from './routes/map';
import { noteRoutes } from './routes/notes';
import { invoiceRoutes } from './routes/invoices';
import { paymentRoutes } from './routes/payments';
import { depositRoutes } from './routes/deposits';
import { crewRoutes } from './routes/crew';
import { reportRoutes } from './routes/reports';
import { autoEmailRoutes } from './routes/autoEmails';
import { warrantyRoutes } from './routes/warranty';
import { estimateRoutes } from './routes/estimates';
import { workOrderRoutes } from './routes/workOrders';
import { registerScheduledNotify } from './routes/scheduledNotify';
import { registerCrewGuard } from './lib/crew';
import { emailRoutes } from './routes/email';
import { microsoftRoutes } from './routes/microsoft';

export interface BuildOptions extends Partial<AppConfig> {
  dataDir: string;
  migrationsDir?: string;
  storage?: FileStorage;
  logger?: boolean;
}

export async function buildApp(opts: BuildOptions) {
  const config: AppConfig = {
    dataDir: opts.dataDir,
    maxUploadMb: opts.maxUploadMb ?? 50,
    publicDir: opts.publicDir,
    secureCookies: opts.secureCookies ?? false,
    googleMapsApiKey: opts.googleMapsApiKey || undefined,
    mail: opts.mail,
    microsoft: opts.microsoft,
  };
  const db = openDb(config.dataDir, opts.migrationsDir ?? path.resolve('db/migrations'));
  const storage = opts.storage ?? new LocalDiskStorage(path.join(config.dataDir, 'uploads'));
  const ctx: Ctx = { db, storage, config };

  const app = Fastify({
    logger: opts.logger ? { level: 'info' } : false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true,
  });
  app.decorate('ctx', ctx);
  app.addHook('onClose', async () => db.$client.close());

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 30 } });
  registerAuth(app, db, config.secureCookies);
  registerCrewGuard(app, db);

  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ message: err.message, ...err.extra });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error(err);
    return reply.code(status).send({ message: status === 500 ? 'Something went wrong on the server.' : err.message });
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    return payload;
  });

  userRoutes(app, ctx);
  contactRoutes(app, ctx);
  jobRoutes(app, ctx);
  photoRoutes(app, ctx);
  documentRoutes(app, ctx);
  shareRoutes(app, ctx);
  settingsRoutes(app, ctx);
  importRoutes(app, ctx);
  revenueRoutes(app, ctx);
  mapRoutes(app, ctx);
  noteRoutes(app, ctx);
  invoiceRoutes(app, ctx);
  paymentRoutes(app, ctx);
  depositRoutes(app, ctx);
  crewRoutes(app, ctx);
  reportRoutes(app, ctx);
  autoEmailRoutes(app, ctx);
  warrantyRoutes(app, ctx);
  estimateRoutes(app, ctx);
  workOrderRoutes(app, ctx);
  registerScheduledNotify(app, ctx);
  emailRoutes(app, ctx);
  microsoftRoutes(app, ctx);

  const publicDir = config.publicDir;
  const indexHtml = publicDir ? path.join(publicDir, 'index.html') : null;
  if (publicDir && indexHtml && fs.existsSync(indexHtml)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      wildcard: false,
      index: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
      },
    });
    // Serve every built file, then fall back to the single-page app for client routes.
    const files = new Set<string>();
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, f.name);
        if (f.isDirectory()) walk(full);
        else files.add('/' + path.relative(publicDir, full).split(path.sep).join('/'));
      }
    };
    walk(publicDir);
    app.get('/*', async (req, reply) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      if (url.startsWith('/api/')) return reply.code(404).send({ message: 'Not found' });
      if (files.has(url) && url !== '/index.html') return reply.sendFile(url.slice(1));
      reply.header('Cache-Control', 'no-cache');
      return reply.type('text/html').send(fs.readFileSync(indexHtml));
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ message: 'Not found' }));
  }

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: Ctx;
  }
}

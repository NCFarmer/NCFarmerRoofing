import path from 'node:path';
import { buildApp } from './app';
import { mailConfigFromEnv } from './lib/mail';
import { microsoftConfigFromEnv } from './lib/microsoft';
import { startReportSchedule } from './routes/reports';
import { startAutoEmailSchedule } from './routes/autoEmails';

const dataDir = path.resolve(process.env.DATA_DIR || './data');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

const app = await buildApp({
  dataDir,
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 50),
  publicDir: path.resolve(process.env.PUBLIC_DIR || 'dist/public'),
  migrationsDir: path.resolve(process.env.MIGRATIONS_DIR || 'db/migrations'),
  // Behind Caddy (HTTPS) in production; plain HTTP when run locally or in tests.
  secureCookies: process.env.SECURE_COOKIES === '1',
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY?.trim() || undefined,
  roofMeasure: process.env.ROOF_MEASURE === '1',
  solarApiKey: process.env.SOLAR_API_KEY?.trim() || undefined,
  mail: mailConfigFromEnv(),
  microsoft: microsoftConfigFromEnv(),
  logger: process.env.LOG !== '0',
});

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port, host });
// Quarterly Excel reports: made by themselves right after each quarter ends.
startReportSchedule(app.ctx, (m) => app.log.info(m));
// Automatic stage emails: checked every 30 seconds.
startAutoEmailSchedule(app.ctx, (m) => app.log.info(m));

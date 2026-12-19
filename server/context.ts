import type { DB } from './db';
import type { FileStorage } from './storage';
import type { MailConfig } from './lib/mail';
import type { MicrosoftConfig } from './lib/microsoft';

export interface AppConfig {
  dataDir: string;
  maxUploadMb: number;
  publicDir?: string;
  secureCookies: boolean;
  /** Browser key for address suggestions and satellite maps. Unset = those features are hidden. */
  googleMapsApiKey?: string;
  /** The Roof measure test tool (ROOF_MEASURE=1 in .env). Off unless turned on. */
  roofMeasure?: boolean;
  /** Server-only Google key for the Solar API (SOLAR_API_KEY). */
  solarApiKey?: string;
  /** The company mailbox for "Send from the CRM" (SMTP_* in .env). Unset = emails open in Outlook/Gmail instead. */
  mail?: MailConfig;
  /** The app registration for "Send from my Outlook" (MS_* in .env). Unset = the option is hidden. */
  microsoft?: MicrosoftConfig;
}

export interface Ctx {
  db: DB;
  storage: FileStorage;
  config: AppConfig;
}

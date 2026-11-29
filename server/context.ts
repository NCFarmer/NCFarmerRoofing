import type { DB } from './db';
import type { FileStorage } from './storage';

export interface AppConfig {
  dataDir: string;
  sitePassword?: string;
  maxUploadMb: number;
  publicDir?: string;
  secureCookies: boolean;
}

export interface Ctx {
  db: DB;
  storage: FileStorage;
  config: AppConfig;
}

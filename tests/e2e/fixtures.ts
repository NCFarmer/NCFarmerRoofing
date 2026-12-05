import { test as base, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export const OWNER = 1; // Nicholas Falk
export const OWNER2 = 2; // David McPherson
export const REP = 3; // Paxton Merriss
export const FIX = path.resolve('tests/fixtures');

export const uid = () => Math.random().toString(36).slice(2, 8);
export const rand7 = () => String(Math.floor(1_000_000 + Math.random() * 8_999_999));

export const TEST_DATA_DIR = path.resolve(process.env.TEST_DATA_DIR || '.test-data');

/**
 * A signed-in session for a user, written straight into the test server's database (as if they
 * had signed in), so each test doesn't have to go through the sign-in screen. The sign-in screen
 * itself is tested in login.spec.ts.
 */
export function newSessionToken(userId: number, dataDir = TEST_DATA_DIR): string {
  const db = new Database(path.join(dataDir, 'crm.db'));
  db.pragma('busy_timeout = 10000');
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  db.prepare('update users set must_change_password = 0 where id = ?').run(userId);
  db.prepare('insert into sessions (created_at, updated_at, user_id, token_hash, last_seen_at, user_agent) values (?, ?, ?, ?, ?, ?)').run(
    now,
    now,
    userId,
    crypto.createHash('sha256').update(token).digest('hex'),
    now,
    'e2e test',
  );
  db.close();
  return token;
}

const apiTokens = new Map<string, string>();
/** Cookie header for API calls as a user (one session per user per test worker). */
export function authCookie(userId: number, dataDir = TEST_DATA_DIR) {
  const key = `${dataDir}:${userId}`;
  if (!apiTokens.has(key)) apiTokens.set(key, newSessionToken(userId, dataDir));
  return `sid=${apiTokens.get(key)}`;
}

/** Thin client for setting up data through the real API. */
export class Api {
  constructor(
    public ctx: APIRequestContext,
    public userId: number,
  ) {}
  private headers() {
    return { cookie: authCookie(this.userId) };
  }
  async json<T = any>(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, data?: unknown): Promise<T> {
    const res = await this.ctx[method](url, { headers: this.headers(), data: data as any });
    if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} -> ${res.status()} ${await res.text()}`);
    return res.json();
  }
  async status(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, data?: unknown) {
    const res = await this.ctx[method](url, { headers: this.headers(), data: data as any });
    return res.status();
  }
  as(userId: number) {
    return new Api(this.ctx, userId);
  }
  async contact(over: Record<string, unknown> = {}) {
    const tag = uid();
    const body = {
      firstName: 'Pat',
      lastName: `Test${tag}`,
      phone: `919${rand7()}`,
      leadSource: 'referral',
      assignedRepId: REP,
      street: `${Math.floor(100 + Math.random() * 9000)} ${tag} Ridge Rd`,
      city: 'Raleigh',
      state: 'NC',
      zip: '27601',
      force: true,
      ...over,
    };
    const res = await this.json<{ id: number; jobId: number; propertyId: number }>('post', '/api/contacts', body);
    return { ...res, ...body, name: `${body.firstName} ${body.lastName}` };
  }
  async photo(jobId: number, file = 'roof-4.jpg', fields: Record<string, string> = {}) {
    const res = await this.ctx.post(`/api/jobs/${jobId}/photos`, {
      headers: this.headers(),
      multipart: {
        album: 'inspection',
        source: 'roll',
        ...fields,
        file: { name: file, mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(FIX, file)) },
      },
    });
    if (!res.ok()) throw new Error(`photo upload -> ${res.status()} ${await res.text()}`);
    return res.json();
  }
  async document(jobId: number, type: string, file = 'sample.pdf', mimeType = 'application/pdf') {
    const res = await this.ctx.post(`/api/jobs/${jobId}/documents`, {
      headers: this.headers(),
      multipart: { type, file: { name: file, mimeType, buffer: fs.readFileSync(path.join(FIX, file)) } },
    });
    if (!res.ok()) throw new Error(`document upload -> ${res.status()}`);
    return res.json();
  }
  job(id: number) {
    return this.json('get', `/api/jobs/${id}`);
  }
  photos(jobId: number) {
    return this.json<any[]>('get', `/api/jobs/${jobId}/photos`);
  }
  async user(name: string, role: string) {
    return this.as(OWNER).json('post', '/api/users', { name, role });
  }
}

/** Serializes tests that change company-wide settings, across workers and projects. */
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const dir = path.resolve('.test-data', `lock-${name}`);
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch {
      if (i > 600) throw new Error(`lock ${name} timed out`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

type Fixtures = {
  api: Api;
  /** Console errors matching this are expected in a test (e.g. network errors while offline). */
  allowConsole: RegExp | null;
  consoleGuard: void;
  signIn: (userId: number, page?: Page) => Promise<void>;
};

export const test = base.extend<Fixtures>({
  allowConsole: [null, { option: true }],
  api: async ({ baseURL }, use) => {
    const ctx = await pwRequest.newContext({ baseURL });
    await use(new Api(ctx, OWNER));
    await ctx.dispose();
  },
  // Every e2e test fails if the browser logs an error (spec section 7).
  consoleGuard: [
    async ({ page, allowConsole }, use) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && !allowConsole?.test(m.text())) errors.push(`console: ${m.text()}`);
      });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      await use();
      expect(errors, 'browser console errors').toEqual([]);
    },
    { auto: true },
  ],
  signIn: async ({ context, baseURL }, use) => {
    await use(async (userId: number) => {
      // A fresh session each time, so a test that signs out doesn't affect the next one.
      await context.addCookies([{ name: 'sid', value: newSessionToken(userId), url: baseURL! }]);
    });
  },
});

export { expect };

/** The page must not scroll sideways (spec: no horizontal scrolling at 390 and 1280 px). */
export async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'horizontal page overflow in px').toBeLessThanOrEqual(0);
}

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

/** The insurance form is folded on phones; open it if needed. */
export async function openDetails(page: Page) {
  const toggle = page.getByRole('region', { name: 'Insurance details' }).getByRole('button', { name: /Insurance and job details/ });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

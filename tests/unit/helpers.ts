import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../server/app';

export const FIXTURES = path.resolve('tests/fixtures');
export const OWNER = 1; // Nicholas Falk
export const OWNER2 = 2; // David McPherson
export const REP = 3; // Paxton Merriss

export async function makeApp(opts: { sitePassword?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-unit-'));
  const app = await buildApp({ dataDir: dir, migrationsDir: path.resolve('db/migrations'), ...opts });
  const call = async (userId: number | null, method: string, url: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (userId) headers.cookie = [`uid=${userId}`, headers.cookie].filter(Boolean).join('; ');
    let payload: string | Buffer | undefined;
    if (body instanceof FormData) {
      const r = new Response(body);
      payload = Buffer.from(await r.arrayBuffer());
      headers['content-type'] = r.headers.get('content-type')!;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await app.inject({ method: method as 'GET', url, headers, payload });
    let json: any = null;
    try {
      json = res.json();
    } catch {
      json = null;
    }
    return { status: res.statusCode, json, raw: res };
  };
  const as = (userId: number | null) => ({
    get: (url: string) => call(userId, 'GET', url),
    post: (url: string, body: unknown = {}) => call(userId, 'POST', url, body),
    put: (url: string, body: unknown = {}) => call(userId, 'PUT', url, body),
    patch: (url: string, body: unknown = {}) => call(userId, 'PATCH', url, body),
    del: (url: string) => call(userId, 'DELETE', url),
    raw: call,
  });
  const close = async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { app, dir, as, close };
}

let counter = 0;
export function contactBody(over: Record<string, unknown> = {}) {
  counter++;
  return {
    firstName: 'Test',
    lastName: `Person${counter}`,
    phone: `919-200-${String(1000 + counter).slice(-4)}`,
    leadSource: 'referral',
    assignedRepId: REP,
    street: `${100 + counter} Test St`,
    city: 'Raleigh',
    state: 'NC',
    zip: '27601',
    ...over,
  };
}

export function photoForm(file: string, fields: Record<string, string> = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ album: 'inspection', source: 'roll', ...fields })) fd.append(k, v);
  const buf = fs.readFileSync(path.join(FIXTURES, file));
  fd.append('file', new File([buf], file, { type: file.endsWith('.png') ? 'image/png' : file.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg' }));
  return fd;
}

import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { DB } from '../db';
import { microsoftAccounts } from '../db/schema';
import { HttpError } from './http';
import { toHtml, type OutgoingMail } from './mail';

/*
 * "Send from my Outlook": each person connects their own Microsoft 365 mailbox once
 * (OAuth 2.0 authorization code flow with PKCE), and the CRM sends as them through the
 * Microsoft Graph API (POST /me/sendMail), so emails land in their Outlook Sent Items.
 * No passwords are stored; the refresh token Microsoft hands back is kept encrypted.
 *
 * Set in .env (from the app registration in Microsoft Entra; README 6c):
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET
 */

export interface MicrosoftConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  /** Overridable only so tests can use a stand-in for Microsoft. */
  authorityBase: string;
  graphBase: string;
}

export function microsoftConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MicrosoftConfig | undefined {
  const clientId = env.MS_CLIENT_ID?.trim();
  const clientSecret = env.MS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return undefined;
  return {
    tenantId: env.MS_TENANT_ID?.trim() || 'organizations',
    clientId,
    clientSecret,
    authorityBase: (env.MS_AUTHORITY_BASE || 'https://login.microsoftonline.com').replace(/\/$/, ''),
    graphBase: (env.MS_GRAPH_BASE || 'https://graph.microsoft.com').replace(/\/$/, ''),
  };
}

export const SCOPES = 'openid profile email offline_access User.Read Mail.Send';

// ---- Refresh tokens are encrypted (AES-256-GCM) with a key derived from the client secret,
// so a copy of the database or a backup alone can't be used to send mail. Renewing the client
// secret means everyone clicks "Connect Outlook" once more.
const key = (cfg: MicrosoftConfig) => Buffer.from(crypto.hkdfSync('sha256', cfg.clientSecret, 'nc-farmer-crm', 'microsoft-refresh-token', 32));

export function encrypt(cfg: MicrosoftConfig, plain: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(cfg), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(cfg: MicrosoftConfig, packed: string): string | null {
  try {
    const [iv, tag, data] = packed.split('.').map((p) => Buffer.from(p, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', key(cfg), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  } catch {
    return null; // the client secret changed: the person needs to connect again
  }
}

// ---- Sign-in round trip ----
interface Pending {
  userId: number;
  verifier: string;
  returnTo: string;
  redirectUri: string;
  expires: number;
}
const pending = new Map<string, Pending>();

export function startConnect(cfg: MicrosoftConfig, userId: number, redirectUri: string, returnTo: string) {
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  const state = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pending.set(state, { userId, verifier, returnTo, redirectUri, expires: Date.now() + 10 * 60_000 });
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `${cfg.authorityBase}/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/authorize?${q}`;
}

/** Looks up (and uses up) a sign-in started by this person. */
export function takePending(state: string, userId: number) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || p.expires < Date.now() || p.userId !== userId) return null;
  return p;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  error?: string;
  error_description?: string;
}

async function tokenRequest(cfg: MicrosoftConfig, form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${cfg.authorityBase}/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, scope: SCOPES, ...form }),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !json.access_token) {
    const err = new HttpError(res.status === 400 ? 400 : 502, `Microsoft said: ${json.error_description?.split('\n')[0] ?? json.error ?? `error ${res.status}`}`, {
      code: json.error === 'invalid_grant' ? 'outlook_reconnect' : 'outlook_error',
    });
    throw err;
  }
  return json;
}

// Access tokens live about an hour; they're kept in memory only.
const accessTokens = new Map<number, { token: string; expires: number }>();

export async function finishConnect(db: DB, cfg: MicrosoftConfig, p: Pending, code: string) {
  const t = await tokenRequest(cfg, { grant_type: 'authorization_code', code, redirect_uri: p.redirectUri, code_verifier: p.verifier });
  if (!t.refresh_token) throw new HttpError(502, 'Microsoft didn’t allow staying connected (offline access). Check the app’s permissions.');
  const me = await graph(cfg, t.access_token, 'GET', '/v1.0/me?$select=mail,userPrincipalName,displayName');
  const email = String(me.mail || me.userPrincipalName || '').toLowerCase();
  if (!email) throw new HttpError(502, 'Microsoft didn’t say which mailbox this is.');
  const values = { userId: p.userId, email, displayName: (me.displayName as string) ?? null, refreshTokenEnc: encrypt(cfg, t.refresh_token) };
  db.insert(microsoftAccounts)
    .values(values)
    .onConflictDoUpdate({ target: microsoftAccounts.userId, set: { ...values, updatedAt: new Date().toISOString() } })
    .run();
  accessTokens.set(p.userId, { token: t.access_token, expires: Date.now() + (t.expires_in - 120) * 1000 });
  return email;
}

export function disconnect(db: DB, userId: number) {
  accessTokens.delete(userId);
  db.delete(microsoftAccounts).where(eq(microsoftAccounts.userId, userId)).run();
}

export function connectedAccount(db: DB, userId: number) {
  return db.select().from(microsoftAccounts).where(eq(microsoftAccounts.userId, userId)).get() ?? null;
}

async function accessToken(db: DB, cfg: MicrosoftConfig, userId: number) {
  const cached = accessTokens.get(userId);
  if (cached && cached.expires > Date.now()) return cached.token;
  const acct = connectedAccount(db, userId);
  if (!acct) throw new HttpError(400, 'Connect your Outlook first (your name at the top → Connect Outlook).', { code: 'outlook_not_connected' });
  const refresh = decrypt(cfg, acct.refreshTokenEnc);
  if (!refresh) {
    disconnect(db, userId);
    throw new HttpError(400, 'Your Outlook connection has expired. Connect Outlook again (your name at the top).', { code: 'outlook_reconnect' });
  }
  try {
    const t = await tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: refresh });
    // Microsoft may hand out a new refresh token each time; keep the newest.
    if (t.refresh_token) db.update(microsoftAccounts).set({ refreshTokenEnc: encrypt(cfg, t.refresh_token) }).where(eq(microsoftAccounts.userId, userId)).run();
    accessTokens.set(userId, { token: t.access_token, expires: Date.now() + (t.expires_in - 120) * 1000 });
    return t.access_token;
  } catch (err) {
    if ((err as HttpError).extra?.code === 'outlook_reconnect') {
      disconnect(db, userId);
      throw new HttpError(400, 'Your Outlook connection has expired or was removed. Connect Outlook again (your name at the top).', { code: 'outlook_reconnect' });
    }
    throw err;
  }
}

async function graph(cfg: MicrosoftConfig, token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${cfg.graphBase}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 202 || res.status === 204) return {};
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code?: string; message?: string } };
  if (!res.ok) throw new HttpError(502, `Outlook didn’t send it: ${json.error?.message ?? `error ${res.status}`}. Nothing was sent.`, { code: 'outlook_error' });
  return json;
}

/** Sends from the person's own Outlook; a copy is saved in their Sent Items. */
export async function sendAsUser(db: DB, cfg: MicrosoftConfig, userId: number, mail: OutgoingMail) {
  const token = await accessToken(db, cfg, userId);
  await graph(cfg, token, 'POST', '/v1.0/me/sendMail', {
    message: {
      subject: mail.subject,
      body: { contentType: 'HTML', content: toHtml(mail.text) },
      toRecipients: [{ emailAddress: { address: mail.to } }],
      attachments: (mail.attachments ?? []).map((a) => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: a.filename,
        contentType: a.contentType,
        contentBytes: a.content.toString('base64'),
      })),
    },
    saveToSentItems: true,
  });
}

/** For tests: forget cached access tokens. */
export function resetMicrosoftCache() {
  accessTokens.clear();
  pending.clear();
}

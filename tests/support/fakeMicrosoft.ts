import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * A stand-in for Microsoft's sign-in (login.microsoftonline.com) and Graph (graph.microsoft.com),
 * just enough of each for "Connect Outlook" and "Send from my Outlook": the authorize page
 * (which "signs in" at once), the token endpoint (codes with PKCE, refresh tokens that rotate,
 * revocation), /me, and /me/sendMail (which records what would have been sent).
 */
export interface FakeMicrosoft {
  url: string;
  clientId: string;
  clientSecret: string;
  mailbox: { mail: string; displayName: string };
  sent: { token: string; body: { message: { subject: string; body: { content: string }; toRecipients: { emailAddress: { address: string } }[]; attachments: { name: string; contentType: string; contentBytes: string }[] }; saveToSentItems: boolean } }[];
  refreshes: number;
  /** Next sign-in is cancelled by the person. */
  denyNext: boolean;
  /** Every refresh token stops working (e.g. the person changed their Microsoft password). */
  revokeAll: () => void;
  close: () => Promise<void>;
}

export async function startFakeMicrosoft(): Promise<FakeMicrosoft> {
  const codes = new Map<string, { challenge: string; redirectUri: string; mailbox: FakeMicrosoft['mailbox'] }>();
  const refreshTokens = new Map<string, FakeMicrosoft['mailbox']>();
  const accessTokens = new Map<string, FakeMicrosoft['mailbox']>();
  const fake = {
    url: '',
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    mailbox: { mail: 'info@ncfarmer.test', displayName: 'NC Farmer Roofing' },
    sent: [] as FakeMicrosoft['sent'],
    refreshes: 0,
    denyNext: false,
    revokeAll: () => refreshTokens.clear(),
    close: () => new Promise<void>((r) => server.close(() => r())),
  } as FakeMicrosoft;

  const issue = (mailbox: FakeMicrosoft['mailbox']) => {
    const access = crypto.randomBytes(16).toString('hex');
    const refresh = crypto.randomBytes(16).toString('hex');
    accessTokens.set(access, mailbox);
    refreshTokens.set(refresh, mailbox);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer' };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const read = () => new Promise<string>((r) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => r(b));
    });

    if (req.method === 'GET' && /\/oauth2\/v2\.0\/authorize$/.test(url.pathname)) {
      const q = url.searchParams;
      const back = new URL(q.get('redirect_uri')!);
      back.searchParams.set('state', q.get('state')!);
      if (fake.denyNext || q.get('client_id') !== fake.clientId) {
        fake.denyNext = false;
        back.searchParams.set('error', 'access_denied');
        back.searchParams.set('error_description', 'AADSTS65004: User declined to consent.');
      } else if (!/Mail\.Send/.test(q.get('scope') ?? '') || !/offline_access/.test(q.get('scope') ?? '') || q.get('code_challenge_method') !== 'S256') {
        back.searchParams.set('error', 'invalid_request');
      } else {
        const code = crypto.randomBytes(12).toString('hex');
        codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, mailbox: { ...fake.mailbox } });
        back.searchParams.set('code', code);
      }
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }

    if (req.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url.pathname)) {
      const f = new URLSearchParams(await read());
      if (f.get('client_id') !== fake.clientId || f.get('client_secret') !== fake.clientSecret) return json(401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const challenge = crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        if (!c || c.redirectUri !== f.get('redirect_uri') || c.challenge !== challenge) return json(400, { error: 'invalid_grant', error_description: 'AADSTS70008: The code is invalid.' });
        return json(200, issue(c.mailbox));
      }
      if (f.get('grant_type') === 'refresh_token') {
        const mailbox = refreshTokens.get(f.get('refresh_token') ?? '');
        if (!mailbox) return json(400, { error: 'invalid_grant', error_description: 'AADSTS50173: The provided grant has expired.' });
        refreshTokens.delete(f.get('refresh_token')!); // rotates
        fake.refreshes++;
        return json(200, issue(mailbox));
      }
      return json(400, { error: 'unsupported_grant_type' });
    }

    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const mailbox = accessTokens.get(token);
    if (url.pathname.startsWith('/v1.0/') && !mailbox) return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token is empty.' } });
    if (req.method === 'GET' && url.pathname === '/v1.0/me') return json(200, { mail: mailbox!.mail, userPrincipalName: mailbox!.mail, displayName: mailbox!.displayName });
    if (req.method === 'POST' && url.pathname === '/v1.0/me/sendMail') {
      fake.sent.push({ token, body: JSON.parse(await read()) });
      res.writeHead(202);
      return res.end();
    }
    json(404, { error: { code: 'NotFound', message: req.url } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

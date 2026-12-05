import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users, sessions } from '../../server/db/schema';
import { hashPassword, passwordProblem, verifyPassword, generateTempPassword } from '../../server/lib/passwords';
import { makeApp, OWNER, OWNER2 } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

/** Calls the API the way a browser does: no helper session, just the cookie the server sets. */
async function post(url: string, body: unknown, cookie?: string) {
  const res = await t.app.inject({ method: 'POST', url, payload: body as object, headers: cookie ? { cookie } : {} });
  const set = res.headers['set-cookie'];
  const sid = (Array.isArray(set) ? set : set ? [set] : []).map((c) => String(c).split(';')[0]).find((c) => c.startsWith('sid='));
  return { status: res.statusCode, json: res.json(), sid, setCookie: set };
}
const get = async (url: string, cookie?: string) => {
  const res = await t.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
  return { status: res.statusCode, json: res.json() };
};

/** An owner makes an account; the person signs in with the temporary password and picks their own. */
async function newPerson(name: string, extra: Record<string, unknown> = {}) {
  const made = await t.as(OWNER).post('/api/users', { name, role: 'rep', ...extra });
  expect(made.status).toBe(200);
  const first = await post('/api/login', { login: made.json.username, password: made.json.temporaryPassword });
  expect(first.status).toBe(200);
  await post('/api/account/password', { currentPassword: made.json.temporaryPassword, newPassword: 'blue shingle ladder' }, first.sid);
  return { id: made.json.id as number, username: made.json.username as string, password: 'blue shingle ladder' };
}

describe('passwords', () => {
  it('are stored only as salted scrypt hashes', async () => {
    const h1 = await hashPassword('blue shingle ladder');
    const h2 = await hashPassword('blue shingle ladder');
    expect(h1).toMatch(/^scrypt\$\d+\$8\$1\$/);
    expect(h1).not.toContain('blue');
    expect(h1).not.toBe(h2); // different salt each time
    expect(await verifyPassword('blue shingle ladder', h1)).toBe(true);
    expect(await verifyPassword('blue shingle laddeR', h1)).toBe(false);
    expect(await verifyPassword('x', null)).toBe(false);
  });

  it('reject weak choices with a plain reason', () => {
    const u = { username: 'paxton', name: 'Paxton Merriss' };
    expect(passwordProblem('short', u)).toMatch(/8 characters/);
    expect(passwordProblem('password123', u)).toMatch(/common/);
    expect(passwordProblem('paxton2026!', u)).toMatch(/username/);
    expect(passwordProblem('zzzzzzzzzz', u)).toMatch(/same character/);
    expect(passwordProblem('blue shingle ladder', u)).toBeNull();
  });

  it('temporary passwords are readable and random', () => {
    const a = generateTempPassword();
    expect(a).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(a).not.toMatch(/[01ilo]/);
    expect(generateTempPassword()).not.toBe(a);
  });
});

describe('sign in', () => {
  it('seeded accounts get usernames but no password until an owner or the server sets one', async () => {
    const u = t.app.ctx.db.select().from(users).where(eq(users.id, OWNER)).get()!;
    expect(u).toMatchObject({ username: 'nicholas', passwordHash: null });
    expect((await post('/api/login', { login: 'nicholas', password: 'anything at all' })).status).toBe(401);
  });

  it('a new account must replace its temporary password before doing anything else', async () => {
    const made = (await t.as(OWNER).post('/api/users', { name: 'Tina Temp', role: 'rep', email: 'Tina@Example.com' })).json;
    expect(made).toMatchObject({ username: 'tina', email: 'tina@example.com' });
    const login = await post('/api/login', { login: 'TINA', password: made.temporaryPassword });
    expect(login.status).toBe(200);
    expect(login.json.mustChangePassword).toBe(true);
    expect(String(login.setCookie)).toMatch(/HttpOnly/i);
    expect(String(login.setCookie)).toMatch(/SameSite=Lax/i);
    expect((await get('/api/contacts', login.sid)).json.code).toBe('password_change_required');
    expect((await post('/api/account/password', { currentPassword: 'wrong', newPassword: 'blue shingle ladder' }, login.sid)).status).toBe(400);
    expect((await post('/api/account/password', { currentPassword: made.temporaryPassword, newPassword: 'short' }, login.sid)).status).toBe(400);
    expect((await post('/api/account/password', { currentPassword: made.temporaryPassword, newPassword: 'blue shingle ladder' }, login.sid)).status).toBe(200);
    expect((await get('/api/contacts', login.sid)).status).toBe(200);
    // The temporary password no longer works; the new one does, by username or email.
    expect((await post('/api/login', { login: 'tina', password: made.temporaryPassword })).status).toBe(401);
    expect((await post('/api/login', { login: 'tina@example.com', password: 'blue shingle ladder' })).status).toBe(200);
  });

  it('a shared email asks for the username instead', async () => {
    await t.as(OWNER).patch(`/api/users/${OWNER}`, { email: 'office@ncfarmer.test' });
    await t.as(OWNER).patch(`/api/users/${OWNER2}`, { email: 'Office@NCFarmer.test' });
    const res = await post('/api/login', { login: 'office@ncfarmer.test', password: 'whatever it is' });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ code: 'shared_email', message: expect.stringMatching(/username/) });
  });

  it('wrong passwords get the same answer as unknown usernames, then lock the account for a while', async () => {
    const p = await newPerson('Larry Lockout');
    const unknown = await post('/api/login', { login: 'nobody-here', password: 'blue shingle ladder' });
    const wrong = await post('/api/login', { login: p.username, password: 'not the password' });
    expect(unknown.json.message).toBe(wrong.json.message);
    // 8 wrong in a row (one above, seven here) lock it.
    for (let i = 0; i < 7; i++) expect((await post('/api/login', { login: p.username, password: `nope ${i}` })).status).toBe(401);
    const locked = await post('/api/login', { login: p.username, password: 'blue shingle ladder' });
    expect(locked.status).toBe(429);
    expect(locked.json.message).toMatch(/locked for 15 more minutes/);
    // An owner's reset unlocks it.
    const reset = (await t.as(OWNER).post(`/api/users/${p.id}/reset-password`)).json;
    expect((await post('/api/login', { login: p.username, password: reset.temporaryPassword })).status).toBe(200);
  });

  it('stays signed in until sign out; sign out ends only that device', async () => {
    const p = await newPerson('Sam Signin');
    const phone = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    const laptop = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    // An old session still works, and its cookie is renewed when used.
    t.app.ctx.db.update(sessions).set({ lastSeenAt: '2020-01-01T00:00:00.000Z' }).where(eq(sessions.userId, p.id)).run();
    const res = await t.app.inject({ method: 'GET', url: '/api/contacts', headers: { cookie: phone } });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/Max-Age=34560000/);
    expect((await post('/api/logout', {}, phone)).status).toBe(200);
    expect((await get('/api/contacts', phone)).status).toBe(401);
    expect((await get('/api/contacts', laptop)).status).toBe(200);
    expect((await get('/api/bootstrap', phone)).json.user).toBeNull();
  });

  it('owners can sign someone out everywhere; deactivating and resetting do it too', async () => {
    const p = await newPerson('Paula Phone');
    const a = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    const b = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    const list = (await t.as(OWNER).get('/api/users')).json.find((u: { id: number }) => u.id === p.id);
    expect(list.devices).toBeGreaterThanOrEqual(2);
    expect((await t.as(OWNER).post(`/api/users/${p.id}/sign-out-everywhere`)).json.signedOut).toBeGreaterThanOrEqual(2);
    expect((await get('/api/contacts', a)).status).toBe(401);
    expect((await get('/api/contacts', b)).status).toBe(401);

    const c = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    await t.as(OWNER).patch(`/api/users/${p.id}`, { active: false });
    expect((await get('/api/contacts', c)).status).toBe(401);
    expect((await post('/api/login', { login: p.username, password: p.password })).status).toBe(401);
  });

  it('changing your own password signs out your other devices but not this one', async () => {
    const p = await newPerson('Chad Change');
    const here = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    const there = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    const r = await post('/api/account/password', { currentPassword: p.password, newPassword: 'gutter apron 2027' }, here);
    expect(r.json.signedOutOtherDevices).toBeGreaterThanOrEqual(1);
    expect((await get('/api/contacts', here)).status).toBe(200);
    expect((await get('/api/contacts', there)).status).toBe(401);
  });

  it('only owners manage accounts, and usernames stay unique', async () => {
    const p = await newPerson('Ronnie Rep');
    const rep = (await post('/api/login', { login: p.username, password: p.password })).sid!;
    expect((await post(`/api/users/${OWNER}/reset-password`, {}, rep)).status).toBe(403);
    expect((await post('/api/users', { name: 'X', role: 'owner' }, rep)).status).toBe(403);
    // Reps see names only, never sign-in details.
    const seen = (await get('/api/users', rep)).json;
    expect(Object.keys(seen[0]).sort()).toEqual(['active', 'id', 'name', 'role']);
    expect((await t.as(OWNER).post('/api/users', { name: 'Dup', role: 'rep', username: 'nicholas' })).status).toBe(400);
    expect((await t.as(OWNER).post('/api/users', { name: 'Bad', role: 'rep', username: 'has space' })).status).toBe(400);
    // Two "Nicholas"es get different usernames automatically.
    expect((await t.as(OWNER).post('/api/users', { name: 'Nicholas Second', role: 'crew' })).json.username).toBe('nicholas2');
  });

  it('photo share links still open without signing in', async () => {
    expect((await get('/api/public/share/not-a-real-token')).json.status).toBe('not_found');
  });
});

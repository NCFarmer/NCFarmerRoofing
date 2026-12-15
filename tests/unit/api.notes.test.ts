import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { pushSubscriptions, sessions } from '../../server/db/schema';
import { mentionedUsernames } from '../../server/routes/notes';
import { pushTransport } from '../../server/lib/push';
import { contactBody, makeApp, OWNER, OWNER2, REP } from './helpers';

let t: Awaited<ReturnType<typeof makeApp>>;
let crew: number;
let jobId: number;
beforeAll(async () => {
  t = await makeApp();
  crew = (await t.as(OWNER).post('/api/users', { name: 'Carl Crew', role: 'crew' })).json.id;
  jobId = (await t.as(OWNER).post('/api/contacts', contactBody({ firstName: 'Nora', lastName: 'Notes', street: '5 Memo Ln' }))).json.jobId;
  // A build, so the crew login can open it.
  await t.as(OWNER).post(`/api/jobs/${jobId}/stage`, { stage: 'job_scheduled' });
});
afterAll(() => t.close());
afterEach(() => vi.restoreAllMocks());

const send = () => vi.spyOn(pushTransport, 'send').mockResolvedValue({ statusCode: 201, body: '', headers: {} });
/** A phone that turned notifications on, for this user's current session. */
async function phoneFor(userId: number, endpoint: string) {
  expect((await t.as(userId).post('/api/push/subscribe', { endpoint, keys: { p256dh: 'BPk3', auth: 'auth-secret' } })).status).toBe(200);
}

describe('@mentions', () => {
  it('finds usernames, once each, ignoring emails and trailing punctuation', () => {
    expect(mentionedUsernames('@paxton can you call her? cc @David. Thanks @paxton')).toEqual(['paxton', 'david']);
    expect(mentionedUsernames('email bob@example.com, not a mention')).toEqual([]);
    expect(mentionedUsernames('(@nicholas) and @a and @car.l_crew-')).toEqual(['nicholas', 'car.l_crew']);
  });
});

describe('notes and tasks', () => {
  it('a note with @mentions gives each person a task and a phone notification', async () => {
    const spy = send();
    await phoneFor(REP, 'https://push.example.com/paxton-phone');
    await phoneFor(OWNER, 'https://push.example.com/nicholas-phone');
    const res = await t.as(OWNER).post(`/api/jobs/${jobId}/notes`, { body: '@paxton please schedule the adjuster. @carl get ladders ready. @nobody @nicholas' });
    expect(res.status).toBe(200);
    expect(res.json.tasks.map((x: { assigneeUsername: string }) => x.assigneeUsername)).toEqual(['paxton', 'carl', 'nicholas']);
    expect(res.json.unknownMentions).toEqual(['nobody']);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1)); // Paxton's phone (Carl has none; Nicholas wrote it)
    const [sub, payload, opts] = spy.mock.calls[0];
    expect(sub).toMatchObject({ endpoint: 'https://push.example.com/paxton-phone', keys: { p256dh: 'BPk3', auth: 'auth-secret' } });
    expect(JSON.parse(String(payload))).toMatchObject({
      title: 'Nicholas Falk mentioned you',
      body: expect.stringContaining('Nora Notes · 5 Memo Ln: @paxton please schedule'),
      url: `/jobs/${jobId}?tab=notes&note=${res.json.id}`,
    });
    expect(opts?.vapidDetails?.publicKey).toBe((await t.as(REP).get('/api/push/key')).json.publicKey);

    const pax = (await t.as(REP).get('/api/reminders')).json;
    expect(pax.tasks).toHaveLength(1);
    expect(pax.tasks[0]).toMatchObject({ authorName: 'Nicholas Falk', homeownerName: 'Nora Notes', jobId, self: false });
    expect(pax.updates[0]).toMatchObject({ kind: 'mention', byName: 'Nicholas Falk', read: false });
    // Mentioning yourself is a reminder to yourself, with no "mentioned you" message.
    const mine = (await t.as(OWNER).get('/api/reminders')).json;
    expect(mine.tasks.map((x: { self: boolean }) => x.self)).toEqual([true]);
    expect(mine.updates).toHaveLength(0);
  });

  it('the task stays until that person completes it; then the author is told', async () => {
    const spy = send();
    await phoneFor(OWNER2, 'https://push.example.com/david-phone');
    const note = (await t.as(OWNER2).post(`/api/jobs/${jobId}/notes`, { body: '@paxton send the supplement' })).json;
    const taskId = note.tasks[0].id;
    expect((await t.as(OWNER).post(`/api/tasks/${taskId}/complete`)).status).toBe(403); // not theirs
    expect((await t.as(REP).get('/api/reminders')).json.tasks.some((x: { id: number }) => x.id === taskId)).toBe(true);

    spy.mockClear();
    expect((await t.as(REP).post(`/api/tasks/${taskId}/complete`)).status).toBe(200);
    expect((await t.as(REP).get('/api/reminders')).json.tasks.some((x: { id: number }) => x.id === taskId)).toBe(false);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy.mock.calls[0][0]).toMatchObject({ endpoint: 'https://push.example.com/david-phone' });
    expect(JSON.parse(String(spy.mock.calls[0][1]))).toMatchObject({ title: 'Paxton Merriss completed your task' });

    const david = (await t.as(OWNER2).get('/api/reminders')).json;
    expect(david.unreadUpdates).toBe(1);
    expect(david.updates[0]).toMatchObject({ kind: 'task_done', byName: 'Paxton Merriss', read: false, noteId: note.id });
    await t.as(OWNER2).post(`/api/notifications/${david.updates[0].id}/read`);
    expect((await t.as(OWNER2).get('/api/reminders')).json.unreadUpdates).toBe(0);

    const notes = (await t.as(crew).get(`/api/jobs/${jobId}/notes`)).json;
    expect(notes.find((n: { id: number }) => n.id === note.id).tasks[0].completedAt).toBeTruthy();

    // Completed by mistake: reopen puts it back, and the author's unread notice goes away.
    await t.as(OWNER2).post('/api/notifications/read-all');
    const again = (await t.as(OWNER2).post(`/api/jobs/${jobId}/notes`, { body: '@paxton one more' })).json.tasks[0].id;
    await t.as(REP).post(`/api/tasks/${again}/complete`);
    expect((await t.as(OWNER2).get('/api/reminders')).json.unreadUpdates).toBe(1);
    await t.as(REP).post(`/api/tasks/${again}/reopen`);
    expect((await t.as(OWNER2).get('/api/reminders')).json.unreadUpdates).toBe(0);
    expect((await t.as(REP).get('/api/reminders')).json.tasks.some((x: { id: number }) => x.id === again)).toBe(true);
  });

  it('anyone can write notes; only the author or an owner deletes them (their tasks go too)', async () => {
    send();
    const note = (await t.as(crew).post(`/api/jobs/${jobId}/notes`, { body: 'Shingles delivered. @paxton fyi' })).json;
    expect((await t.as(REP).del(`/api/notes/${note.id}`)).status).toBe(403);
    expect((await t.as(crew).del(`/api/notes/${note.id}`)).status).toBe(200);
    expect((await t.as(REP).get('/api/reminders')).json.tasks.some((x: { noteId: number }) => x.noteId === note.id)).toBe(false);
    const other = (await t.as(crew).post(`/api/jobs/${jobId}/notes`, { body: 'another' })).json;
    expect((await t.as(OWNER).del(`/api/notes/${other.id}`)).status).toBe(200);
    expect((await t.as(REP).post(`/api/jobs/${jobId}/notes`, { body: '   ' })).status).toBe(400);
    expect((await t.as(REP).post(`/api/jobs/${jobId}/notes`, { body: 'x'.repeat(5001) })).status).toBe(400);
  });

  it('deactivated people can\'t be mentioned', async () => {
    send();
    const gone = (await t.as(OWNER).post('/api/users', { name: 'Gina Gone', role: 'rep' })).json;
    await t.as(OWNER).patch(`/api/users/${gone.id}`, { active: false });
    expect((await t.as(REP).get('/api/mentionable')).json.some((u: { id: number }) => u.id === gone.id)).toBe(false);
    const note = (await t.as(REP).post(`/api/jobs/${jobId}/notes`, { body: `@${gone.username} hello` })).json;
    expect(note.tasks).toHaveLength(0);
    expect(note.unknownMentions).toEqual([gone.username]);
  });
});

describe('phone notifications', () => {
  it('a phone that is signed out (or signed out everywhere) stops getting them', async () => {
    const spy = send();
    await phoneFor(crew, 'https://push.example.com/carl-phone');
    expect(t.app.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, crew)).all()).toHaveLength(1);
    await t.as(OWNER).post(`/api/users/${crew}/sign-out-everywhere`);
    expect(t.app.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, crew)).all()).toHaveLength(0);
    expect(t.app.ctx.db.select().from(sessions).where(eq(sessions.userId, crew)).all()).toHaveLength(0);
    t.forget(crew);
    await t.as(OWNER).post(`/api/jobs/${jobId}/notes`, { body: '@carl call me' });
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).not.toHaveBeenCalled();
  });

  it('a device that turned notifications off is forgotten', async () => {
    const spy = vi.spyOn(pushTransport, 'send').mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410 }));
    const rita = (await t.as(OWNER).post('/api/users', { name: 'Rita Push', role: 'rep' })).json;
    await phoneFor(rita.id, 'https://push.example.com/rita-old');
    await t.as(OWNER).post(`/api/jobs/${jobId}/notes`, { body: `@${rita.username} hi` });
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await vi.waitFor(() => expect(t.app.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, rita.id)).all()).toHaveLength(0));
  });

  it('only accepts real subscriptions, and only removes your own', async () => {
    expect((await t.as(REP).post('/api/push/subscribe', { endpoint: 'http://insecure.example.com/x', keys: { p256dh: 'a', auth: 'b' } })).status).toBe(400);
    expect((await t.as(REP).post('/api/push/subscribe', { endpoint: 'https://push.example.com/x' })).status).toBe(400);
    await phoneFor(OWNER2, 'https://push.example.com/david-laptop');
    await t.as(REP).post('/api/push/unsubscribe', { endpoint: 'https://push.example.com/david-laptop' });
    expect(t.app.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, 'https://push.example.com/david-laptop')).all()).toHaveLength(1);
    await t.as(OWNER2).post('/api/push/unsubscribe', { endpoint: 'https://push.example.com/david-laptop' });
    expect(t.app.ctx.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, 'https://push.example.com/david-laptop')).all()).toHaveLength(0);
  });
});

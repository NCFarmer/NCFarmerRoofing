import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import type { DB } from '../db';
import { contacts, jobs, notes, notifications, properties, pushSubscriptions, tasks, users, type User } from '../db/schema';
import { currentUser } from '../auth';
import { badRequest, forbidden, notFound, toId } from '../lib/http';
import { loadJob } from '../lib/access';
import { pushTo, vapidKeys } from '../lib/push';

/*
 * Job notes with @mentions. Each active person @-mentioned gets a task, which stays in their
 * Reminders until they mark it complete; then the note's author is told. Anyone signed in can
 * write notes on any job (notes don't change the job itself); only the author or an owner can
 * delete one.
 */

const MENTION = /(^|[^A-Za-z0-9._-])@([A-Za-z0-9][A-Za-z0-9._-]{1,39})/g;

/** Usernames @-mentioned in a note, lower case, once each, in order. A trailing full stop isn't part of the name. */
export function mentionedUsernames(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(MENTION)) {
    const name = m[2].toLowerCase().replace(/[._-]+$/, '');
    if (name.length >= 2 && !out.includes(name)) out.push(name);
  }
  return out;
}

const snippet = (body: string, max = 120) => {
  const one = body.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

function jobLabel(db: DB, jobId: number) {
  const { property, contact } = loadJob(db, jobId);
  return { homeowner: `${contact.firstName} ${contact.lastName}`.trim(), street: property.street };
}

function serializeNotes(db: DB, rows: (typeof notes.$inferSelect)[]) {
  const ids = rows.map((n) => n.id);
  const taskRows = ids.length ? db.select().from(tasks).where(inArray(tasks.noteId, ids)).orderBy(asc(tasks.id)).all() : [];
  const people = new Map(
    db
      .select()
      .from(users)
      .all()
      .map((u) => [u.id, u]),
  );
  return rows.map((n) => ({
    id: n.id,
    jobId: n.jobId,
    body: n.body,
    createdAt: n.createdAt,
    authorId: n.authorId,
    authorName: people.get(n.authorId)?.name ?? '',
    tasks: taskRows
      .filter((t) => t.noteId === n.id)
      .map((t) => ({
        id: t.id,
        assigneeId: t.assigneeId,
        assigneeName: people.get(t.assigneeId)?.name ?? '',
        assigneeUsername: people.get(t.assigneeId)?.username ?? '',
        completedAt: t.completedAt,
      })),
  }));
}

export function noteRoutes(app: FastifyInstance, { db }: Ctx) {
  const log = (msg: string) => app.log.warn(msg);

  // Everyone who can be @-mentioned (active people), for the suggestions while typing.
  app.get('/api/mentionable', async (req) => {
    currentUser(req);
    return db
      .select({ id: users.id, name: users.name, username: users.username, role: users.role })
      .from(users)
      .where(eq(users.active, true))
      .orderBy(asc(users.name))
      .all()
      .filter((u) => u.username);
  });

  app.get('/api/jobs/:id/notes', async (req) => {
    currentUser(req);
    const { job } = loadJob(db, toId((req.params as { id: string }).id));
    return serializeNotes(db, db.select().from(notes).where(eq(notes.jobId, job.id)).orderBy(desc(notes.createdAt), desc(notes.id)).all());
  });

  app.post('/api/jobs/:id/notes', async (req) => {
    const me = currentUser(req);
    const { job } = loadJob(db, toId((req.params as { id: string }).id));
    const body = String((req.body as { body?: unknown })?.body ?? '').trim();
    if (!body) throw badRequest('Write something first.');
    if (body.length > 5000) throw badRequest('Notes can be up to 5,000 characters.');

    const names = mentionedUsernames(body);
    const mentioned: User[] = names.length
      ? db
          .select()
          .from(users)
          .where(and(inArray(users.username, names), eq(users.active, true)))
          .all()
          .sort((a, b) => names.indexOf(a.username!) - names.indexOf(b.username!)) // in the order they were mentioned
      : [];
    const { note, created } = db.transaction((tx) => {
      const note = tx.insert(notes).values({ jobId: job.id, authorId: me.id, body }).returning().get();
      const created = mentioned.map((u) => {
        const task = tx.insert(tasks).values({ noteId: note.id, assigneeId: u.id }).returning().get();
        // Mentioning yourself makes a reminder for yourself, without a "mentioned you" message.
        if (u.id !== me.id) tx.insert(notifications).values({ userId: u.id, kind: 'mention', taskId: task.id }).run();
        return { task, user: u };
      });
      return { note, created };
    });

    const label = jobLabel(db, job.id);
    for (const { task, user } of created) {
      if (user.id === me.id) continue;
      void pushTo(
        db,
        user.id,
        {
          title: `${me.name} mentioned you`,
          body: `${label.homeowner} · ${label.street}: ${snippet(body)}`,
          url: `/jobs/${job.id}?tab=notes&note=${note.id}`,
          tag: `task-${task.id}`,
        },
        log,
      );
    }
    return { ...serializeNotes(db, [note])[0], unknownMentions: names.filter((n) => !mentioned.some((u) => u.username === n)) };
  });

  app.delete('/api/notes/:id', async (req) => {
    const me = currentUser(req);
    const note = db.select().from(notes).where(eq(notes.id, toId((req.params as { id: string }).id))).get();
    if (!note) throw notFound('Note not found');
    if (note.authorId !== me.id && me.role !== 'owner') throw forbidden('Only the person who wrote a note (or an owner) can delete it.');
    db.delete(notes).where(eq(notes.id, note.id)).run(); // its tasks and their notifications go with it
    return { ok: true };
  });

  const loadTask = (id: number) => {
    const task = db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!task) throw notFound('Task not found');
    const note = db.select().from(notes).where(eq(notes.id, task.noteId)).get()!;
    return { task, note };
  };

  app.post('/api/tasks/:id/complete', async (req) => {
    const me = currentUser(req);
    const { task, note } = loadTask(toId((req.params as { id: string }).id));
    if (task.assigneeId !== me.id) throw forbidden('Only the person it was assigned to can mark it complete.');
    if (task.completedAt) return { ok: true, completedAt: task.completedAt };
    const completedAt = new Date().toISOString();
    db.transaction((tx) => {
      tx.update(tasks).set({ completedAt }).where(eq(tasks.id, task.id)).run();
      // Done: their own "mentioned you" message is no longer news.
      tx.update(notifications)
        .set({ readAt: completedAt })
        .where(and(eq(notifications.taskId, task.id), eq(notifications.userId, me.id), isNull(notifications.readAt)))
        .run();
      if (note.authorId !== me.id) tx.insert(notifications).values({ userId: note.authorId, kind: 'task_done', taskId: task.id }).run();
    });
    if (note.authorId !== me.id) {
      const label = jobLabel(db, note.jobId);
      void pushTo(
        db,
        note.authorId,
        {
          title: `${me.name} completed your task`,
          body: `${label.homeowner} · ${label.street}: ${snippet(note.body)}`,
          url: `/jobs/${note.jobId}?tab=notes&note=${note.id}`,
          tag: `done-${task.id}`,
        },
        log,
      );
    }
    return { ok: true, completedAt };
  });

  // Marked complete by mistake: back to open (no message is sent).
  app.post('/api/tasks/:id/reopen', async (req) => {
    const me = currentUser(req);
    const { task } = loadTask(toId((req.params as { id: string }).id));
    if (task.assigneeId !== me.id) throw forbidden('Only the person it was assigned to can reopen it.');
    db.update(tasks).set({ completedAt: null }).where(eq(tasks.id, task.id)).run();
    db.delete(notifications).where(and(eq(notifications.taskId, task.id), eq(notifications.kind, 'task_done'), isNull(notifications.readAt))).run();
    return { ok: true };
  });

  // Everything for the bell at the top: my open tasks, and news for me.
  app.get('/api/reminders', async (req) => {
    const me = currentUser(req);
    const open = db
      .select({ task: tasks, note: notes, job: jobs, property: properties, contact: contacts, author: users.name })
      .from(tasks)
      .innerJoin(notes, eq(tasks.noteId, notes.id))
      .innerJoin(jobs, eq(notes.jobId, jobs.id))
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .innerJoin(users, eq(notes.authorId, users.id))
      .where(and(eq(tasks.assigneeId, me.id), isNull(tasks.completedAt)))
      .orderBy(asc(notes.createdAt))
      .all();
    const news = db
      .select({ n: notifications, task: tasks, note: notes, job: jobs, property: properties, contact: contacts })
      .from(notifications)
      .innerJoin(tasks, eq(notifications.taskId, tasks.id))
      .innerJoin(notes, eq(tasks.noteId, notes.id))
      .innerJoin(jobs, eq(notes.jobId, jobs.id))
      .innerJoin(properties, eq(jobs.propertyId, properties.id))
      .innerJoin(contacts, eq(properties.contactId, contacts.id))
      .where(and(eq(notifications.userId, me.id), sql`(${notifications.readAt} is null or ${notifications.createdAt} > ${new Date(Date.now() - 14 * 86_400_000).toISOString()})`))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(50)
      .all();
    const names = new Map(
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .all()
        .map((u) => [u.id, u.name]),
    );
    const where = (r: { job: typeof jobs.$inferSelect; property: typeof properties.$inferSelect; contact: typeof contacts.$inferSelect }) => ({
      jobId: r.job.id,
      homeownerName: `${r.contact.firstName} ${r.contact.lastName}`.trim(),
      street: r.property.street,
    });
    const updates = news.map((r) => ({
      id: r.n.id,
      kind: r.n.kind,
      createdAt: r.n.createdAt,
      read: !!r.n.readAt,
      taskId: r.task.id,
      noteId: r.note.id,
      noteSnippet: snippet(r.note.body),
      // "mention": who wrote it; "task_done": who completed it.
      byName: r.n.kind === 'mention' ? (names.get(r.note.authorId) ?? '') : (names.get(r.task.assigneeId) ?? ''),
      ...where(r),
    }));
    return {
      tasks: open.map((r) => ({
        id: r.task.id,
        noteId: r.note.id,
        noteBody: r.note.body,
        createdAt: r.note.createdAt,
        authorName: r.author,
        self: r.note.authorId === me.id,
        ...where(r),
      })),
      updates,
      unreadUpdates: updates.filter((u) => !u.read && u.kind === 'task_done').length,
    };
  });

  app.post('/api/notifications/:id/read', async (req) => {
    const me = currentUser(req);
    db.update(notifications)
      .set({ readAt: new Date().toISOString() })
      .where(and(eq(notifications.id, toId((req.params as { id: string }).id)), eq(notifications.userId, me.id)))
      .run();
    return { ok: true };
  });

  app.post('/api/notifications/read-all', async (req) => {
    const me = currentUser(req);
    db.update(notifications)
      .set({ readAt: new Date().toISOString() })
      .where(and(eq(notifications.userId, me.id), isNull(notifications.readAt)))
      .run();
    return { ok: true };
  });

  // ---- Phone notifications ----
  app.get('/api/push/key', async (req) => {
    currentUser(req);
    return { publicKey: vapidKeys(db).publicKey };
  });

  app.post('/api/push/subscribe', async (req) => {
    const me = currentUser(req);
    const s = (req.body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    const endpoint = String(s.endpoint ?? '');
    const p256dh = String(s.keys?.p256dh ?? '');
    const auth = String(s.keys?.auth ?? '');
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) throw badRequest('That isn’t a notification subscription.');
    // One device = one subscription; if someone else signed in on it before, it's now this person's.
    const sessionId = req.sessionId!;
    db.insert(pushSubscriptions)
      .values({ userId: me.id, sessionId, endpoint, p256dh, auth })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: me.id, sessionId, p256dh, auth, updatedAt: new Date().toISOString() } })
      .run();
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    const me = currentUser(req);
    const endpoint = String((req.body as { endpoint?: unknown })?.endpoint ?? '');
    db.delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, me.id)))
      .run();
    return { ok: true };
  });
}

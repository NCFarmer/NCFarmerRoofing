import * as webpushModule from 'web-push';
import { eq } from 'drizzle-orm';
import type { DB } from '../db';
import { pushSubscriptions, settings } from '../db/schema';

/*
 * Phone/computer notifications with the Web Push standard. The server's VAPID key pair
 * (its identity towards Apple/Google/Mozilla push services) is made on first use and kept
 * in the settings table, so nothing has to be configured.
 */

// web-push is a CommonJS module; depending on the loader its functions sit on the namespace or on .default.
const webpush = ((webpushModule as unknown as { default?: typeof webpushModule }).default ?? webpushModule) as typeof webpushModule;

/** How messages leave the server. Tests replace `send` to see what would be sent. */
export const pushTransport = {
  send: (...args: Parameters<typeof webpushModule.sendNotification>) => webpush.sendNotification(...args),
};

export interface PushMessage {
  title: string;
  body: string;
  /** Opened when the notification is tapped. */
  url: string;
  /** Notifications with the same tag replace each other instead of piling up. */
  tag: string;
}

function setting(db: DB, key: string) {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

export function vapidKeys(db: DB) {
  let publicKey = setting(db, 'vapidPublicKey');
  let privateKey = setting(db, 'vapidPrivateKey');
  if (!publicKey || !privateKey) {
    const k = webpush.generateVAPIDKeys();
    publicKey = k.publicKey;
    privateKey = k.privateKey;
    db.insert(settings).values({ key: 'vapidPublicKey', value: publicKey }).onConflictDoUpdate({ target: settings.key, set: { value: publicKey } }).run();
    db.insert(settings).values({ key: 'vapidPrivateKey', value: privateKey }).onConflictDoUpdate({ target: settings.key, set: { value: privateKey } }).run();
  }
  return { publicKey, privateKey };
}

/** Push services need a contact for the sender; the site's own address is used (no personal email). */
const subject = () => (process.env.DOMAIN && process.env.DOMAIN !== 'localhost' ? `https://${process.env.DOMAIN}` : 'https://localhost');

/** Sends to every device the person turned notifications on for. Never throws: the note is saved either way. */
export async function pushTo(db: DB, userId: number, message: PushMessage, log?: (msg: string) => void): Promise<number> {
  const subs = db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).all();
  if (!subs.length) return 0;
  const { publicKey, privateKey } = vapidKeys(db);
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await pushTransport.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message), {
          TTL: 4 * 24 * 60 * 60,
          urgency: 'high',
          topic: message.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined,
          vapidDetails: { subject: subject(), publicKey, privateKey },
        });
        sent++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // The device turned notifications off or the app was removed: forget it.
        if (status === 404 || status === 410) db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id)).run();
        else log?.(`Push to user ${userId} failed: ${status ?? (err as Error).message}`);
      }
    }),
  );
  return sent;
}

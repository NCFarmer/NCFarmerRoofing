import crypto from 'node:crypto';
import { promisify } from 'node:util';

/*
 * Passwords are stored only as scrypt hashes (Node's built-in, memory-hard KDF):
 *   scrypt$N$r$p$<salt b64>$<hash b64>
 * so the cost can be raised later without breaking existing passwords.
 */

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [kind, n, r, p, saltB64, hashB64] = stored.split('$');
  if (kind !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** A hash to check against when the username doesn't exist, so a wrong username takes as long as a wrong password. */
let dummy: string | null = null;
export async function dummyHash() {
  dummy ??= await hashPassword(crypto.randomBytes(12).toString('hex'));
  return dummy;
}

// No look-alike characters (0/O, 1/l/I), so a temporary password can be read out over the phone.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** e.g. "kp7m-xq3t-9vnd": about 70 bits, easy to type on a phone. */
export function generateTempPassword(): string {
  const bytes = crypto.randomBytes(12);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

const COMMON = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'qwertyuiop',
  'iloveyou', 'letmein1', 'welcome1', 'abc12345', 'roofing1', 'roofing123', 'farmer123', 'ncfarmer',
  'ncfarmerroofing', 'changeme', '11111111', '00000000', 'aaaaaaaa',
]);

/** Returns a reason the password isn't acceptable, or null when it's fine. */
export function passwordProblem(password: string, user: { username: string | null; name: string }): string | null {
  if (password.length < 8) return 'Use at least 8 characters.';
  if (password.length > 200) return 'That password is too long.';
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'That password is too common. Pick something less guessable.';
  if (user.username && lower.includes(user.username.toLowerCase())) return "Don't use your username in your password.";
  if (/^(.)\1+$/.test(password)) return "Don't use the same character over and over.";
  for (const part of user.name.toLowerCase().split(/\s+/)) {
    if (part.length >= 3 && lower === part) return "Don't use your name as your password.";
  }
  return null;
}

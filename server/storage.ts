import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

/**
 * Where photos and documents live. Everything else in the app talks to this
 * interface only, so an S3-compatible implementation can be dropped in later
 * without changing any route code.
 */
export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  getBuffer(key: string): Promise<Buffer>;
  getStream(key: string): Readable;
  exists(key: string): Promise<boolean>;
  size(key: string): Promise<number>;
  copy(fromKey: string, toKey: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export class LocalDiskStorage implements FileStorage {
  constructor(private root: string) {
    fs.mkdirSync(root, { recursive: true });
  }

  private resolve(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid storage key');
    return full;
  }

  async put(key: string, data: Buffer) {
    const full = this.resolve(key);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, full);
  }

  getBuffer(key: string) {
    return fsp.readFile(this.resolve(key));
  }

  getStream(key: string) {
    return fs.createReadStream(this.resolve(key));
  }

  async exists(key: string) {
    try {
      await fsp.access(this.resolve(key));
      return true;
    } catch {
      return false;
    }
  }

  async size(key: string) {
    return (await fsp.stat(this.resolve(key))).size;
  }

  async copy(fromKey: string, toKey: string) {
    const to = this.resolve(toKey);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(this.resolve(fromKey), to);
  }

  async delete(key: string) {
    await fsp.rm(this.resolve(key), { force: true });
  }
}

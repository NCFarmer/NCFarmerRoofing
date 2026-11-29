// Starts the built server against a fresh, empty test database and upload folder.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const dataDir = path.resolve(process.env.TEST_DATA_DIR || '.test-data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const child = spawn(process.execPath, ['dist/server.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, DATA_DIR: dataDir, PORT: process.env.TEST_PORT || '4173', LOG: '0', SITE_PASSWORD: '' },
});
const stop = () => child.kill('SIGTERM');
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code) => process.exit(code ?? 0));

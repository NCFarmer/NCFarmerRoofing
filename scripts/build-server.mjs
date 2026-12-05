// Bundles the server (and the backup tool) into dist/. Dependencies stay external
// and are loaded from node_modules at runtime.
import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node22', format: 'esm', packages: 'external', sourcemap: true, logLevel: 'info' };
await build({ ...common, entryPoints: ['server/index.ts'], outfile: 'dist/server.mjs' });
await build({ ...common, entryPoints: ['server/backup.ts'], outfile: 'dist/backup.mjs' });
await build({ ...common, entryPoints: ['server/admin.ts'], outfile: 'dist/admin.mjs' });

// Bundles the pages (TypeScript) with esbuild into web/dist: the game's page and its workers, and the
// friend's page (friend.html, guest.js).
//   node web/build.mjs [--watch]
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, 'dist');
const watch = process.argv.includes('--watch');
const opts = {
  entryPoints: { 'main': 'src/main.ts', 'host/worker': 'src/host/worker.ts', 'host/io-worker': 'src/host/io-worker.ts', 'host/clock-worker': 'src/host/clock-worker.ts', 'host/download-worker': 'src/host/download-worker.ts',
    'guest': 'src/guest.ts', 'audio-worklet': 'src/audio-worklet.ts' },
  absWorkingDir: HERE, outdir: DIST, bundle: true, format: 'esm', target: ['chrome131'], sourcemap: true,
  minify: !watch, logLevel: 'info',
};
fs.mkdirSync(DIST, { recursive: true });
for (const page of ['index.html', 'friend.html']) fs.copyFileSync(path.join(HERE, page), path.join(DIST, page));
if (watch) await (await esbuild.context(opts)).watch();
else await esbuild.build(opts);

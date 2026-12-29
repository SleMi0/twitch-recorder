import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const DIST = 'dist';

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });

const shared = {
  bundle: true,
  target: 'chrome116',
  logLevel: 'warning',
};

await build({
  ...shared,
  entryPoints: {
    background: 'src/background.ts',
    'offscreen/offscreen': 'src/offscreen/offscreen.ts',
    'popup/popup': 'src/popup/popup.ts',
    player: 'src/player/player.ts',
  },
  outdir: DIST,
  format: 'esm',
});

await build({
  ...shared,
  entryPoints: { content: 'src/content.ts', 'remux-worker': 'src/player/remuxWorker.ts', 'mp4-worker': 'src/player/mp4Worker.ts' },
  outdir: DIST,
  format: 'iife',
});

// The esm entries are emitted under their source sub-folders; hoist them to dist root.
const { rename } = await import('node:fs/promises');
for (const [from, to] of [
  ['offscreen/offscreen.js', 'offscreen.js'],
  ['popup/popup.js', 'popup.js'],
]) {
  await rename(`${DIST}/${from}`, `${DIST}/${to}`);
}
await rm(`${DIST}/offscreen`, { recursive: true, force: true });
await rm(`${DIST}/popup`, { recursive: true, force: true });

for (const [from, to] of [
  ['src/manifest.json', 'manifest.json'],
  ['src/popup/popup.html', 'popup.html'],
  ['src/popup/popup.css', 'popup.css'],
  ['src/offscreen/offscreen.html', 'offscreen.html'],
  ['src/player/player.html', 'player.html'],
  ['src/player/player.css', 'player.css'],
]) {
  await cp(from, `${DIST}/${to}`);
}
await mkdir(`${DIST}/icons`, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await cp(`src/icons/icon${size}.png`, `${DIST}/icons/icon${size}.png`);
}
await cp('src/fonts', `${DIST}/fonts`, { recursive: true });

console.log('Build OK: manifest.json, background.js, content.js, popup.js, popup.html, popup.css, offscreen.js, offscreen.html, player.js, player.html, player.css, remux-worker.js, mp4-worker.js, icons/, fonts/');

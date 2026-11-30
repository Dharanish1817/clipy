import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../src', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'clipy-camera-'));
after(() => rmSync(out, { recursive: true, force: true }));
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--strict', '--target', 'ES2022', '--module', 'commonjs', '--lib', 'ES2022,DOM', '--skipLibCheck', '--rootDir', root, '--outDir', out, join(root, 'lib/cameraPreviewSocket.ts')]);
const { connectCameraPreview, CAMERA_PREVIEW_FORMAT_RGBA, RECONNECT_DELAYS_MS, FRAME_TIMEOUT_MS = 5000 } = require(join(out, 'lib/cameraPreviewSocket.js'));

function frame() {
  const buffer = new ArrayBuffer(20);
  const trailer = new DataView(buffer, 4);
  [1, 1, 1, CAMERA_PREVIEW_FORMAT_RGBA].forEach((value, i) => trailer.setUint32(i * 4, value, true));
  return { data: buffer };
}
async function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [], warnings = [], frames = [];
  let recovered = 0;
  const dispose = connectCameraPreview({
    getUrl: async () => 'ws://localhost/preview',
    createSocket: () => {
      const socket = { onopen: null, onmessage: null, onclose: null, onerror: null, closed: 0, close() { this.closed++; } };
      sockets.push(socket);
      return socket;
    },
    onFrame: value => frames.push(value),
    onUnavailable: value => warnings.push(value),
    onRecovered: () => recovered++,
  });
  t.after(dispose);
  await Promise.resolve();
  return { sockets, warnings, frames, recovered: () => recovered, dispose, async tick(ms) { t.mock.timers.tick(ms); await Promise.resolve(); } };
}
test('no first frame triggers warning, reconnect and recovery', async t => {
  const s = await setup(t);
  await s.tick(FRAME_TIMEOUT_MS - 1);
  assert.equal(s.warnings.length, 0);
  await s.tick(1);
  assert.equal(s.warnings.length, 1);
  assert.equal(s.sockets[0].closed, 1);
  await s.tick(RECONNECT_DELAYS_MS[0]);
  assert.equal(s.sockets.length, 2);
  s.sockets[1].onmessage(frame());
  assert.equal(s.recovered(), 1);
  assert.equal(s.frames.length, 1);
});
test('valid frames extend the deadline, malformed frames do not', async t => {
  const s = await setup(t);
  await s.tick(FRAME_TIMEOUT_MS - 1);
  s.sockets[0].onmessage(frame());
  await s.tick(FRAME_TIMEOUT_MS - 1);
  assert.equal(s.warnings.length, 0);
  s.sockets[0].onmessage({ data: new ArrayBuffer(1) });
  await s.tick(1);
  assert.equal(s.warnings.length, 1);
  assert.equal(s.frames.length, 1);
});
test('warning is not repeated throughout an outage', async t => {
  const s = await setup(t);
  await s.tick(FRAME_TIMEOUT_MS);
  await s.tick(RECONNECT_DELAYS_MS[0]);
  await s.tick(FRAME_TIMEOUT_MS);
  assert.equal(s.warnings.length, 1);
});
test('socket errors cancel the old watchdog and reconnect once', async t => {
  const s = await setup(t);
  s.sockets[0].onerror();
  await s.tick(RECONNECT_DELAYS_MS[0]);
  assert.equal(s.sockets.length, 2);
  await s.tick(FRAME_TIMEOUT_MS - RECONNECT_DELAYS_MS[0]);
  assert.equal(s.warnings.length, 0);
  assert.equal(s.sockets[1].closed, 0);
});
test('dispose cancels inactivity and pending reconnects', async t => {
  const s = await setup(t);
  s.dispose();
  await s.tick(FRAME_TIMEOUT_MS * 2);
  assert.equal(s.warnings.length, 0);
  assert.equal(s.sockets.length, 1);
  assert.equal(s.sockets[0].closed, 1);
});

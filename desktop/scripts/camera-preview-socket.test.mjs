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
const { connectCameraPreview, CAMERA_PREVIEW_FORMAT_RGBA, RECONNECT_DELAYS_MS, ACTIVITY_TIMEOUT_MS = 5000 } = require(join(out, 'lib/cameraPreviewSocket.js'));
// Fixed protocol value: also exercises regressions against the old client.
const HEARTBEAT = { data: 'clipy-camera-preview:alive' };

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
function open(socket) { socket.onopen?.({}); }
function assertClosed(socket) {
  assert.equal(socket.closed, 1);
  for (const name of ['onopen', 'onmessage', 'onerror', 'onclose']) assert.equal(socket[name], null);
}
test('silent established socket closes before reconnect and recovers on a frame', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  await s.tick(ACTIVITY_TIMEOUT_MS - 1);
  assert.equal(s.warnings.length, 0);
  await s.tick(1);
  assert.equal(s.warnings.length, 1);
  assertClosed(s.sockets[0]);
  await s.tick(RECONNECT_DELAYS_MS[0]);
  assert.equal(s.sockets.length, 2);
  open(s.sockets[1]);
  s.sockets[1].onmessage(frame());
  assert.equal(s.recovered(), 1);
  assert.equal(s.frames.length, 1);
});
test('slow handshake does not start the liveness deadline', async t => {
  const s = await setup(t);
  await s.tick(ACTIVITY_TIMEOUT_MS * 2);
  assert.equal(s.warnings.length, 0);
  assert.equal(s.sockets.length, 1);
  assert.equal(s.sockets[0].closed, 0);
  open(s.sockets[0]);
  s.sockets[0].onmessage(frame());
  assert.equal(s.frames.length, 1);
});
test('slow camera start with heartbeats never reports an outage', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  for (let i = 0; i < 7; i++) {
    await s.tick(2000);
    s.sockets[0].onmessage(HEARTBEAT);
    assert.equal(s.warnings.length, 0);
    assert.equal(s.sockets[0].closed, 0);
  }
  assert.equal(s.frames.length, 0);
  s.sockets[0].onmessage(frame());
  assert.equal(s.frames.length, 1);
  assert.equal(s.recovered(), 0);
});
test('paused camera keeps its socket and resumes without false reporting', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  s.sockets[0].onmessage(frame());
  for (let i = 0; i < 7; i++) {
    await s.tick(2000);
    s.sockets[0].onmessage(HEARTBEAT);
    assert.equal(s.warnings.length, 0);
    assert.equal(s.sockets[0].closed, 0);
  }
  assert.equal(s.sockets.length, 1);
  assert.equal(s.frames.length, 1);
  s.sockets[0].onmessage(frame());
  assert.equal(s.frames.length, 2);
  assert.equal(s.recovered(), 0);
});
test('valid frames and heartbeats extend the deadline; malformed messages do not', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  await s.tick(ACTIVITY_TIMEOUT_MS - 1);
  s.sockets[0].onmessage(frame());
  await s.tick(ACTIVITY_TIMEOUT_MS - 1);
  s.sockets[0].onmessage(HEARTBEAT);
  await s.tick(ACTIVITY_TIMEOUT_MS - 1);
  assert.equal(s.warnings.length, 0);
  s.sockets[0].onmessage({ data: new ArrayBuffer(1) });
  s.sockets[0].onmessage({ data: 'unrecognized' });
  await s.tick(1);
  assert.equal(s.warnings.length, 1);
  assertClosed(s.sockets[0]);
  assert.equal(s.frames.length, 1);
});
test('heartbeat clears transport warning without fabricating a frame', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  await s.tick(ACTIVITY_TIMEOUT_MS);
  await s.tick(RECONNECT_DELAYS_MS[0]);
  open(s.sockets[1]);
  s.sockets[1].onmessage(HEARTBEAT);
  assert.equal(s.recovered(), 1);
  assert.equal(s.frames.length, 0);
  await s.tick(ACTIVITY_TIMEOUT_MS);
  assert.equal(s.warnings.length, 2);
  assertClosed(s.sockets[1]);
});
test('repeated stalls close each socket without repeated outage warnings', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  await s.tick(ACTIVITY_TIMEOUT_MS);
  assertClosed(s.sockets[0]);
  await s.tick(RECONNECT_DELAYS_MS[0]);
  open(s.sockets[1]);
  await s.tick(ACTIVITY_TIMEOUT_MS);
  assertClosed(s.sockets[1]);
  assert.equal(s.warnings.length, 1);
  await s.tick(RECONNECT_DELAYS_MS[1]);
  assert.equal(s.sockets.length, 3);
});
test('socket errors cancel old watchdog and reconnect once', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  s.sockets[0].onerror();
  assertClosed(s.sockets[0]);
  await s.tick(RECONNECT_DELAYS_MS[0]);
  assert.equal(s.sockets.length, 2);
  open(s.sockets[1]);
  await s.tick(ACTIVITY_TIMEOUT_MS - RECONNECT_DELAYS_MS[0]);
  assert.equal(s.warnings.length, 0);
  assert.equal(s.sockets[1].closed, 0);
});
test('dispose cancels watchdog and closes current connection', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  s.dispose();
  await s.tick(ACTIVITY_TIMEOUT_MS * 2);
  assert.equal(s.warnings.length, 0);
  assert.equal(s.sockets.length, 1);
  assertClosed(s.sockets[0]);
});
test('dispose during reconnect backoff prevents opening another socket', async t => {
  const s = await setup(t);
  open(s.sockets[0]);
  s.sockets[0].onerror();
  s.dispose();
  await s.tick(ACTIVITY_TIMEOUT_MS * 2);
  assert.equal(s.warnings.length, 0);
  assert.equal(s.sockets.length, 1);
  assertClosed(s.sockets[0]);
});

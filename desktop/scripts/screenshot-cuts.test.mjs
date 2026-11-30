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
const out = mkdtempSync(join(tmpdir(), 'clipy-cuts-'));
after(() => rmSync(out, { recursive: true, force: true }));
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--strict', '--target', 'ES2022', '--module', 'commonjs', '--lib', 'ES2022,DOM', '--skipLibCheck', '--rootDir', root, '--outDir', out, join(root, 'vendor/lib/screenshots/render.ts')]);
const { flattenScene } = require(join(out, 'vendor/lib/screenshots/render.js'));

function flatten(t, cuts, crop = null) {
  // Record the actual renderer's drawImage calls without a browser dependency.
  class Canvas {
    width = 100;
    height = 100;
    draws = [];
    getContext() {
      return { canvas: this, clearRect() {}, drawImage: (...args) => this.draws.push(args.slice(1)) };
    }
  }
  const previous = globalThis.document;
  globalThis.document = { createElement: () => new Canvas() };
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  return flattenScene(new Canvas(), { width: 100, height: 100 }, { version: 1, shapes: [], crop, cuts });
}
const cut = (axis, from, to) => ({ axis, from, to });
const dims = canvas => [canvas.width, canvas.height];

test('full row removal preserves valid column cuts', t => {
  const canvas = flatten(t, [cut('rows', 0, 100), cut('columns', 20, 40)]);
  assert.deepEqual(dims(canvas), [80, 100]);
  assert.deepEqual(canvas.draws, [[0, 0, 20, 100, 0, 0, 20, 100], [40, 0, 60, 100, 20, 0, 60, 100]]);
});
test('full column removal preserves valid row cuts', t => {
  assert.deepEqual(dims(flatten(t, [cut('columns', 0, 100), cut('rows', 10, 30)])), [100, 80]);
});
test('whole-axis removal after crop preserves cuts on the other axis', t => {
  assert.deepEqual(dims(flatten(t, [cut('rows', 10, 50), cut('rows', 50, 90), cut('columns', 30, 50)], { x: 10, y: 10, width: 80, height: 80 })), [60, 80]);
});
test('ordinary cuts still apply on both axes', t => {
  assert.deepEqual(dims(flatten(t, [cut('rows', 20, 40), cut('columns', 30, 60)])), [70, 80]);
});
test('full removal on both axes retains the existing fallback', t => {
  assert.deepEqual(dims(flatten(t, [cut('rows', 0, 100), cut('columns', 0, 100)])), [100, 100]);
});

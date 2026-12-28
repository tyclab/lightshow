import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// ESLint guards direct imports. Follow dynamic imports and transitive shared dependencies as well.
test('the browser bundle leaves server and show internals out of every chunk', async () => {
  const { metafile } = await build({
    entryPoints: ['public-src/main.jsx'], bundle: true, write: false, metafile: true,
    format: 'esm', jsx: 'automatic', jsxImportSource: 'preact', loader: { '.js': 'jsx' },
  });
  const inputs = new Set(Object.values(metafile.outputs).flatMap(out => Object.keys(out.inputs)));
  assert.ok(inputs.has('public-src/main.jsx'));
  assert.deepEqual([...inputs].filter(path => /^src\/(server|show)\//.test(path)), []);
});

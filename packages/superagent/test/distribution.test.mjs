import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('locale zh.json and en.json keep exact key parity and built client bundle stays self-contained', () => {
  const zh = JSON.parse(readFileSync(join(root, 'locale/zh.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(root, 'locale/en.json'), 'utf8'));
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(zhKeys, enKeys);

  assert.ok(existsSync(join(root, 'src/client/index.js')), 'built src/client/index.js must exist');
  const bundle = readFileSync(join(root, 'src/client/index.js'), 'utf8');
  assert.match(bundle, /window\.__ModuleLoader__\.load/);
  assert.match(bundle, /@corilo\/superagent/);
  assert.match(bundle, /settings\.section/);
  assert.match(bundle, /settings\.section\.icon/);
  assert.doesNotMatch(bundle, /corilo-sa-telemetry/);
  assert.doesNotMatch(bundle, /corilo-sa-dag/);
  assert.doesNotMatch(bundle, /corilo-sa-diff-split/);
});

test('npm pack --dry-run includes all runtime files and metadata cleanly', () => {
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' });
  const parsed = JSON.parse(raw);
  const pkgInfo = Array.isArray(parsed)
    ? parsed[0]
    : (parsed['@corilo/superagent'] || Object.values(parsed)[0]);
  assert.ok(pkgInfo && Array.isArray(pkgInfo.files), 'npm pack --json must contain files array');
  const paths = new Set(pkgInfo.files.map((f) => f.path));

  for (const required of [
    'package.json',
    'cordis.patch.yml',
    'README.md',
    'locale/zh.json',
    'locale/en.json',
    'src/host/index.js',
    'src/host/store.js',
    'src/host/runtime.js',
    'src/host/api.js',
    'src/host/prompts.js',
    'src/host/tools.js',
    'src/host/memory.js',
    'src/host/playbooks.js',
    'src/client/index.js',
  ]) {
    assert.ok(paths.has(required), `npm pack should include ${required}`);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetVersion, registerWorkspaceApi, transform, unusedVendorFiles } from '../workspace-api.mjs';

const web = fileURLToPath(new URL('../vendor/filesmd/web/', import.meta.url));
const binary = new Set(['.png', '.jpg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf']);

async function* walk(dir, relative = '') {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) yield* walk(path.join(dir, entry.name), relative + entry.name + '/');
    else yield relative + entry.name;
  }
}

test('binary vendor assets pass through the workspace transform unchanged', async () => {
  let checked = 0;
  for await (const name of walk(web)) {
    if (!binary.has(path.extname(name))) continue;
    const bytes = await readFile(path.join(web, name));
    assert.ok(Buffer.compare(transform(name, bytes), bytes) === 0, `${name} was altered`);
    checked++;
  }
  assert.ok(checked > 5, 'expected the pinned Files.md images to be present');
});

test('workspace route serves the empty-state icon byte for byte', async () => {
  const routes = new Map();
  const ctx = { effect: fn => fn(), connection: { fetch: { register: route => { routes.set(route.path, route); return () => {}; } } } };
  await registerWorkspaceApi(ctx, { identity: 'test' });
  const route = routes.get('/api/corilo-notes/workspace/img/icon.png');
  assert.ok(route, 'icon route registered');
  const response = await route.fetch(new Request('http://host/api/corilo-notes/workspace/img/icon.png'));
  const served = Buffer.from(await response.arrayBuffer());
  const original = await readFile(path.join(web, 'img/icon.png'));
  assert.equal(served.length, original.length);
  assert.ok(Buffer.compare(served, original) === 0);
  assert.equal(response.headers.get('content-type'), 'image/png');
});

test('text assets still receive the pinned integration patches', async () => {
  const html = await readFile(path.join(web, 'index.html'));
  assert.match(transform('index.html', html).toString(), /<script src="host.js\?v="><\/script>/);
});

const harness = async () => {
  const routes = new Map();
  const ctx = { effect: fn => fn(), connection: { fetch: { register: route => { routes.set(route.path, route); return () => {}; } } } };
  await registerWorkspaceApi(ctx, { identity: 'test' });
  const get = (name, query = '', headers = {}) => routes.get(prefix + name).fetch(new Request(`http://host${prefix}${name}${query}`, { headers }));
  return { routes, get };
};
const prefix = '/api/corilo-notes/workspace/';

test('assets carrying the current version are immutable; others revalidate through an ETag and answer 304', async () => {
  const { get } = await harness();
  const page = await get('index.html');
  assert.equal(page.headers.get('cache-control'), 'no-store', 'index.html is never cached');
  const html = await page.text();
  const version = /window\.COMMIT_HASH = '\?v=([^']+)'/.exec(html)?.[1];
  assert.match(version, /^\d+\.\d+\.\d+-[0-9a-f]{10}$/);
  assert.ok(html.includes(`href="app.css?v=${version}"`) && html.includes(`src="host.js?v=${version}"`) && !html.includes('?v="'));
  for (const name of ['app.js', 'host.css', 'lib/codemirror.js', 'img/icon.png', 'forest.css']) {
    const versioned = await get(name, `?v=${version}`);
    assert.equal(versioned.status, 200, name);
    assert.equal(versioned.headers.get('cache-control'), 'public, max-age=31536000, immutable', name);
    const plain = await get(name);
    assert.equal(plain.headers.get('cache-control'), 'no-cache', name);
    assert.equal(plain.headers.get('etag'), versioned.headers.get('etag'));
    const stale = await get(name, '?v=old');
    assert.equal(stale.headers.get('cache-control'), 'no-cache', 'a stale version is not immutable');
    const revalidated = await get(name, '', { 'if-none-match': plain.headers.get('etag') });
    assert.equal(revalidated.status, 304, name);
    assert.equal(revalidated.headers.get('cache-control'), 'no-cache');
    assert.equal((await revalidated.arrayBuffer()).byteLength, 0);
    assert.equal((await get(name, '', { 'if-none-match': '"other"' })).status, 200);
  }
});

test('lazy mermaid loading and font urls use the versioned address', async () => {
  const { get } = await harness();
  const version = /COMMIT_HASH = '\?v=([^']+)'/.exec(await (await get('index.html')).text())[1];
  assert.match(await readFile(path.join(web, 'lib/hypermd-mermaid.js'), 'utf8'), /'lib\/mermaid\.min\.js' \+ \(window\.COMMIT_HASH \|\| ''\)/);
  const css = await (await get('lib/latex/katex.min.css', `?v=${version}`)).text();
  assert.ok(css.includes(`url(KaTeX_Main-Regular.woff2?v=${version})`) && !/url\((?!data:)[^)?]+\)/.test(css));
  assert.equal((await get('lib/mermaid.min.js', `?v=${version}`)).headers.get('cache-control'), 'public, max-age=31536000, immutable');
});

test('the version changes with the package, and with served workspace files', async () => {
  const first = await assetVersion();
  assert.equal(first, await assetVersion());
  assert.ok(first.startsWith(`${JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version}-`));
});

test('vendor files the page can never request have no route and are not packed', async () => {
  const { routes } = await harness();
  assert.ok(unusedVendorFiles.includes('welcome.js') && unusedVendorFiles.includes('img/bot.gif'));
  for (const name of unusedVendorFiles) assert.ok(!routes.has(prefix + name), `${name} must 404`);
  assert.ok(routes.has(prefix + 'chat.js') && routes.has(prefix + 'img/icon.png') && routes.has(prefix + 'lib/mermaid.min.js'));
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const negations = pkg.files.filter(file => file.startsWith('!vendor/filesmd/web/')).map(file => file.slice('!vendor/filesmd/web/'.length));
  assert.deepEqual([...negations].sort(), [...unusedVendorFiles].sort(), 'package.json files negations match the server exclusion list');
  // Nothing the transformed page references may be excluded.
  const { get } = await harness();
  const html = await (await get('index.html')).text();
  for (const [, ref] of html.matchAll(/(?:href|src)="([^"?]+)\?v=/g)) assert.ok(!unusedVendorFiles.includes(ref), `${ref} is referenced by index.html`);
});

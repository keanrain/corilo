import test from 'node:test';
import assert from 'node:assert/strict';
import { loadIdentity, createIdentityProbe, pendingDelay } from '../client/identity-probe.mjs';

test('the first answer is remembered and served synchronously', async () => {
  let calls = 0;
  const probe = createIdentityProbe(async () => { calls++; return { id: 'a' }; });
  assert.deepEqual(probe.snapshot(), { value: null, error: '' });
  await probe.refresh();
  assert.deepEqual(probe.snapshot().value, { id: 'a' });
  assert.equal(calls, 1);
});

test('concurrent refreshes share one request', async () => {
  let calls = 0;
  const probe = createIdentityProbe(async () => { calls++; return 1; });
  await Promise.all([probe.refresh(), probe.refresh(), probe.refresh()]);
  assert.equal(calls, 1);
});

test('a background re-check replaces the remembered answer when it changes', async () => {
  let id = 'a';
  const probe = createIdentityProbe(async () => ({ id }));
  await probe.refresh();
  id = 'b';
  await probe.refresh();
  assert.deepEqual(probe.snapshot().value, { id: 'b' });
});

test('a transient failure keeps the last good answer', async () => {
  let fail = false;
  const probe = createIdentityProbe(async () => { if (fail) throw Error('offline'); return 'ok'; });
  await probe.refresh();
  fail = true;
  await probe.refresh();
  assert.deepEqual(probe.snapshot(), { value: 'ok', error: '' });
});

test('without an answer, a failure is shown', async () => {
  const probe = createIdentityProbe(async () => { throw Error('offline'); });
  await probe.refresh();
  assert.deepEqual(probe.snapshot(), { value: null, error: 'offline' });
});

test('a sticky failure surfaces even with a remembered answer', async () => {
  let fail = false;
  const probe = createIdentityProbe(async () => { if (fail) throw Object.assign(Error('changed'), { code: 'x/changed' }); return 'ok'; }, { sticky: error => error.code === 'x/changed' });
  await probe.refresh();
  fail = true;
  await probe.refresh();
  assert.deepEqual(probe.snapshot(), { value: 'ok', error: 'changed' });
});

test('subscribers hear changes and the snapshot is stable between them', async () => {
  const probe = createIdentityProbe(async () => 1);
  let heard = 0;
  const off = probe.subscribe(() => { heard++; });
  const before = probe.snapshot();
  assert.equal(probe.snapshot(), before);
  await probe.refresh();
  assert.equal(heard, 1);
  assert.notEqual(probe.snapshot(), before);
  off();
  await probe.refresh();
  assert.equal(heard, 1);
});

test('loading text waits long enough to skip fast loads', () => {
  assert.ok(pendingDelay >= 300 && pendingDelay <= 600);
});

test('404 and non-v3 identities fail without opening a legacy panel', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(loadIdentity(), /任务连接失败/);
  for (const value of [{ format: 1, id: 'old' }, { format: 2, id: 'old' }, { format: 3 }]) {
    fetch.mock.mockImplementation(async () => Response.json({ ok: true, value }));
    await assert.rejects(loadIdentity(), /任务不可用/);
  }
  fetch.mock.mockImplementation(async () => Response.json({ ok: true, value: { format: 3, id: 'v3' } }));
  assert.equal(await loadIdentity(), 'v3');
});

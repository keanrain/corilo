import test from 'node:test';
import assert from 'node:assert/strict';
import { createModeProbe, pendingDelay } from '../client/mode-probe.mjs';

test('the first answer is remembered and served synchronously', async () => {
  let calls = 0;
  const probe = createModeProbe(async () => { calls++; return { id: 'a' }; });
  assert.deepEqual(probe.snapshot(), { value: null, error: '' });
  await probe.refresh();
  assert.deepEqual(probe.snapshot().value, { id: 'a' });
  assert.equal(calls, 1);
});

test('concurrent refreshes share one request', async () => {
  let calls = 0;
  const probe = createModeProbe(async () => { calls++; return 1; });
  await Promise.all([probe.refresh(), probe.refresh(), probe.refresh()]);
  assert.equal(calls, 1);
});

test('a background re-check replaces the remembered answer when it changes', async () => {
  let id = 'a';
  const probe = createModeProbe(async () => ({ id }));
  await probe.refresh();
  id = 'b';
  await probe.refresh();
  assert.deepEqual(probe.snapshot().value, { id: 'b' });
});

test('a transient failure keeps the last good answer', async () => {
  let fail = false;
  const probe = createModeProbe(async () => { if (fail) throw Error('offline'); return 'ok'; });
  await probe.refresh();
  fail = true;
  await probe.refresh();
  assert.deepEqual(probe.snapshot(), { value: 'ok', error: '' });
});

test('without an answer, a failure is shown', async () => {
  const probe = createModeProbe(async () => { throw Error('offline'); });
  await probe.refresh();
  assert.deepEqual(probe.snapshot(), { value: null, error: 'offline' });
});

test('a sticky failure surfaces even with a remembered answer', async () => {
  let fail = false;
  const probe = createModeProbe(async () => { if (fail) throw Object.assign(Error('changed'), { code: 'x/changed' }); return 'ok'; }, { sticky: error => error.code === 'x/changed' });
  await probe.refresh();
  fail = true;
  await probe.refresh();
  assert.deepEqual(probe.snapshot(), { value: 'ok', error: 'changed' });
});

test('subscribers hear changes and the snapshot is stable between them', async () => {
  const probe = createModeProbe(async () => 1);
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

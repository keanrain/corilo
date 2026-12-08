import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSuperagentApi } from '../src/host/api.js';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';

test('HTTP API rejects non-JSON, malformed JSON, unknown fields, and returns structured errors', async (t) => {
  const store = new SuperagentStore(':memory:');
  const fakeCtx = {
    get: () => null,
    effect: (fn) => fn(),
    connection: {
      fetch: {
        routes: new Map(),
        register(def) {
          this.routes.set(def.path, def);
          return () => this.routes.delete(def.path);
        },
      },
    },
  };
  const runtime = new SuperagentRuntime(fakeCtx, store, { pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });

  registerSuperagentApi(fakeCtx, runtime);
  const overviewRoute = fakeCtx.connection.fetch.routes.get('/api/corilo-superagent/overview');
  const dispatchRoute = fakeCtx.connection.fetch.routes.get('/api/corilo-superagent/tasks/dispatch');
  const pauseRoute = fakeCtx.connection.fetch.routes.get('/api/corilo-superagent/pause');

  // 415 on non-JSON content-type
  const r415 = await overviewRoute.fetch(new Request('http://localhost/api/corilo-superagent/overview', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '{}',
  }));
  assert.equal(r415.status, 415);

  // 400 on invalid JSON
  const r400 = await overviewRoute.fetch(new Request('http://localhost/api/corilo-superagent/overview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  }));
  assert.equal(r400.status, 400);

  // Unknown field rejected cleanly
  const badField = await (await overviewRoute.fetch(new Request('http://localhost/api/corilo-superagent/overview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nope: 1 }),
  }))).json();
  assert.equal(badField.ok, false);
  assert.match(badField.error.message, /未知参数/);

  // pause requires boolean
  const badPause = await (await pauseRoute.fetch(new Request('http://localhost/api/corilo-superagent/pause', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paused: 'yes' }),
  }))).json();
  assert.equal(badPause.ok, false);

  // Valid dispatch succeeds
  const created = await (await dispatchRoute.fetch(new Request('http://localhost/api/corilo-superagent/tasks/dispatch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'API 任务', brief: '从面板派发' }),
  }))).json();
  assert.equal(created.ok, true);
  assert.equal(created.value.title, 'API 任务');
});

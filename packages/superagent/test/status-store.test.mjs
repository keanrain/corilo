import test from 'node:test';
import assert from 'node:assert/strict';
import { createStatusStore, isInboxTask, sessionActivityStatus } from '../src/client/status-store.js';

test('DSH only receives running activities in the bound Main Session or the matching worker', async () => {
  const tasks = [
    { id: '1', status: 'running', workerSessionId: 'worker', workerParentSessionId: 'main' },
    { id: '2', status: 'running', workerSessionId: 'other-worker', workerParentSessionId: 'old-main' },
    { id: '3', status: 'waiting_human', workerSessionId: 'blocked' },
    { id: '4', status: 'failed', workerSessionId: 'failed' },
    { id: '5', status: 'queued' },
  ];
  const store = createStatusStore({ fetchStatus: async () => ({ tasks, masterSessionId: 'main' }) });
  const check = ({ tasks, masterSessionId }) => {
    const visible = sessionId => Object.fromEntries(tasks.flatMap(task => {
      const status = sessionActivityStatus(task, sessionId, masterSessionId);
      return status ? [[task.id, status]] : [];
    }));
    assert.deepEqual(visible('main'), { 1: 'running', 3: 'waiting', 4: 'failed', 5: 'waiting' });
    assert.deepEqual(visible('worker'), { 1: 'running' });
    assert.deepEqual(visible('blocked'), { 3: 'waiting' });
    assert.deepEqual(visible('tutor'), {});
    assert.deepEqual(visible(null), {});
    assert.deepEqual(tasks.filter(isInboxTask).map(t => t.id).sort(), ['3', '4']);
  };
  check(await store.fetchOnce());
  check(store.hydrateFromOverview({ tasks, masterSessionId: 'main', stats: { active: 3, inbox: 2 } }));
  assert.equal(sessionActivityStatus(tasks[0], 'main', null), null);
  assert.equal(sessionActivityStatus({ status: 'done' }, 'main', 'main'), null);
});

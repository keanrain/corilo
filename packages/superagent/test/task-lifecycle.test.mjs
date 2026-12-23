import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { SuperagentStore } from '../src/host/store.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sa-lifecycle-'));
  const dataRoot = join(root, 'assistant');
  const store = new SuperagentStore(':memory:');
  const activations = [], messages = [];
  const services = {
    subagents: {
      getProvider: () => ({}),
      async startActivation(spec) { activations.push(spec); return { childId: spec.childId }; },
      async sendMessage(_parent, id) { messages.push(id); },
    },
    sessionController: {
      async resolveAgent(id) { return { agent: { id } }; },
      async prompt() {},
    },
  };
  const runtime = new SuperagentRuntime({ get: key => services[key], logger: () => ({}) }, store, { dataRoot });
  runtime.setMasterSession('main');
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  function queue(options = {}) {
    return store.createTask({ title: 'Task', brief: 'Write report', ...options }, { tasksDir: join(dataRoot, 'tasks') });
  }
  async function pump() {
    await runtime.pumpEffects();
    if (runtime.pumping) await t.waitFor(() => assert.ok(!runtime.pumping));
  }
  return { root, dataRoot, queue, pump, services, activations, messages, store };
}

test('concurrent tasks can publish the same filename without overwriting each other', async t => {
  const { queue, pump, services, store } = fixture(t);
  services.subagents.startActivation = async ({ childId, cwd }) => {
    writeFileSync(join(cwd, 'report.md'), childId, { flag: 'wx' });
    return { childId };
  };
  const tasks = [queue(), queue()];
  await pump();
  assert.equal(store.countRunning(), 2);
  assert.notEqual(tasks[0].cwd, tasks[1].cwd);
  for (const { id, cwd } of tasks) {
    assert.equal(readFileSync(join(cwd, 'report.md'), 'utf8'), store.getTask(id).workerSessionId);
  }
});

test('worker folders wait for native capacity and survive replacing a child on explicit retry', async t => {
  const { root, queue, pump, services, activations, store } = fixture(t);
  const task = queue();
  services.subagents.capacityOf = () => ({ limit: 1, running: 1 });
  await pump();
  assert.equal(existsSync(task.cwd), false);
  delete services.subagents.capacityOf;
  await pump();
  assert.equal(activations[0].cwd, task.cwd);
  assert.equal(statSync(task.cwd).mode & 0o777, 0o700);
  const file = join(task.cwd, 'report.md');
  writeFileSync(file, 'v1');
  store.updateSettings({ defaultCwd: root });
  store.recordReport(task.id, { kind: 'failed', summary: 'Interrupted' });
  services.workspaceRegistry = { archivedSessionIds: ['main'] };
  store.setMasterSessionId('new-main');
  store.retryTask(task.id);
  await pump();
  assert.equal(activations[1].parent.id, 'new-main');
  assert.notEqual(activations[1].childId, activations[0].childId);
  assert.equal(activations[1].cwd, task.cwd);
  assert.equal(readFileSync(file, 'utf8'), 'v1');
  store.cancelTask(task.id);
  assert.equal(existsSync(file), true);
});

test('a missing original directory blocks both delivery and retry until restored', async t => {
  const { root, queue, pump, activations, messages, store } = fixture(t);
  const task = queue();
  await pump();
  const saved = join(root, 'moved');
  renameSync(task.cwd, saved);
  store.queueMessageToWorker(task.id, 'follow up');
  await pump();
  assert.equal(store.getTask(task.id).status, 'failed');
  assert.ok(store.getTask(task.id).error.includes(task.cwd));
  store.retryTask(task.id);
  await pump();
  assert.equal(store.getTask(task.id).status, 'failed');
  assert.equal(existsSync(task.cwd), false);
  assert.equal(activations.length, 1);
  assert.deepEqual(messages, []);
  renameSync(saved, task.cwd);
  store.retryTask(task.id);
  await pump();
  assert.deepEqual(messages, [activations[0].childId]);
});

test('first launch rejects foreign files, a deleted project, and linked parent directories', async t => {
  const { root, dataRoot, queue, pump, activations, store } = fixture(t);
  const foreign = queue();
  mkdirSync(foreign.cwd, { recursive: true });
  writeFileSync(join(foreign.cwd, 'existing.md'), 'keep');
  const project = join(root, 'project');
  mkdirSync(project);
  const explicit = queue({ cwd: project });
  renameSync(project, join(root, 'other'));
  await pump();
  assert.match(store.getTask(foreign.id).error, /已有文件/);
  assert.equal(store.getTask(explicit.id).status, 'failed');
  assert.equal(existsSync(project), false);
  const tasks = join(dataRoot, 'tasks');
  renameSync(tasks, join(root, 'old'));
  symlinkSync(root, tasks, 'dir');
  const linked = queue();
  await pump();
  assert.equal(store.getTask(linked.id).status, 'failed');
  assert.equal(existsSync(join(root, linked.id)), false);
  assert.deepEqual(activations, []);
});

for (const code of ['NOT_FOUND', 'CONTINUATION_UNAVAILABLE', 'UNAUTHORIZED', 'NOT_RESUMABLE', 'session/not-found']) {
  test(`terminal follow-up error ${code} fails once without replaying the assignment`, async t => {
    const { queue, pump, services, activations, store } = fixture(t);
    const task = queue();
    await pump();
    if (code === 'session/not-found') services.sessionController.resolveAgent = async () => ({ error: { code } });
    else services.subagents.sendMessage = async () => { throw Object.assign(new Error('unavailable'), { code }); };
    store.queueMessageToWorker(task.id, 'follow up');
    await pump();
    assert.equal(store.getTask(task.id).status, 'failed');
    assert.equal(store.getDecisionInbox()[0].id, task.id);
    assert.equal(activations.length, 1);
    assert.equal(store.db.prepare("SELECT status FROM effects WHERE kind='deliver_worker'").get().status, 'done');
    if (code === 'UNAUTHORIZED') {
      store.retryTask(task.id);
      await pump();
      assert.equal(activations.length, 1);
      assert.match(store.getTask(task.id).error, /权限/);
    }
  });
}

test('a busy service leaves the delivery queued and transient errors still back off', async t => {
  const { queue, pump, services, store } = fixture(t);
  const task = queue();
  await pump();
  const delivery = store.db.prepare("SELECT status, attempts FROM effects WHERE kind='deliver_worker'");
  store.queueMessageToWorker(task.id, 'follow up');
  let code = 'CAPACITY_EXCEEDED';
  services.subagents.sendMessage = async () => { throw Object.assign(new Error(code), { code }); };
  await pump();
  assert.deepEqual({ ...delivery.get() }, { status: 'pending', attempts: 0 });
  code = 'ETIMEDOUT';
  await pump();
  assert.deepEqual({ ...delivery.get() }, { status: 'pending', attempts: 1 });
  assert.equal(store.getTask(task.id).status, 'running');
});

test('follow-up cannot write in a different live directory even if the original still exists', async t => {
  const { root, queue, pump, services, messages, store } = fixture(t);
  const task = queue();
  await pump();
  const child = store.getTask(task.id).workerSessionId;
  services.agents = { get: id => id === child && { id, session: {}, ctx: { tools: {}, systemPrompt: {} } } };
  services.workingDirectory = { get: () => root };
  store.queueMessageToWorker(task.id, 'follow up');
  await pump();
  assert.match(store.getTask(task.id).error, /工作目录已改变/);
  assert.deepEqual(messages, []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { SuperagentStore } from '../src/host/store.js';

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sa-lifecycle-'));
  const dataRoot = join(root, 'assistant');
  const store = new SuperagentStore(':memory:');
  const activations = [], messages = [];
  const services = {
    subagents: {
      getProvider: () => ({}),
      async startActivation(spec) { activations.push(spec); return { childId: spec.childId }; },
      async sendMessage(_parent, id, content) { messages.push({ id, text: content[0].text }); },
    },
    sessionController: {
      async resolveAgent(id) { return { agent: { id } }; },
      async prompt() {},
    },
  };
  const runtime = new SuperagentRuntime({ get: key => services[key], logger: () => ({}) }, store, { dataRoot, ...options });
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
  return { root, dataRoot, queue, pump, services, activations, messages, store, runtime };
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

test('a report without a bound Main is undelivered, never acknowledged', async t => {
  const { store, pump } = fixture(t);
  store.db.prepare("DELETE FROM meta WHERE key = 'master_session_id'").run();
  const id = store.enqueueEffect('relay_main', null, { summary: 'Result' });
  await pump();
  assert.equal(store.listDeadRelays()[0].id, id);
});

test('deleting Main leaves queued reports undelivered even if the next Main opens before delivery', async t => {
  const { runtime, store, services, queue, pump } = fixture(t);
  const task = queue();
  await pump();
  store.recordReport(task.id, { kind: 'ready', summary: 'Done' });
  const [queued] = store.dueEffects();
  const sent = [];
  services.sessionController.prompt = async req => sent.push(req.sessionId);
  runtime.handleDeletedSessions(['main']);
  runtime.setMasterSession('replacement');
  // The pump can have already fetched this row before awaiting an earlier effect.
  await runtime.executeEffect(queued);
  await pump();
  assert.deepEqual(sent, []);
  assert.equal(store.countDeadRelays(), 1);
  assert.equal(store.getTask(task.id).status, 'done');
});

test('after Main deletion only the dispatching coordinator takes over among multiple candidates', async t => {
  const { runtime, services, store, activations, pump } = fixture(t);
  const candidates = ['one', 'two'].map(id => ({ id, meta: { agentPreset: 'superagent-coordinator' } }));
  services.agents = { list: () => candidates, get: id => candidates.find(agent => agent.id === id) };
  services.sessionController.resolveAgent = async id => ({ agent: services.agents.get(id) });
  runtime.handleDeletedSessions(['main']);
  await assert.rejects(runtime.ensureMasterSession(), /多个可用的主对话/);
  assert.equal(store.getMasterSessionId(), null);
  const task = await runtime.dispatchTask({ title: 'Choose', brief: 'Use this coordinator' }, candidates[1]);
  await pump();
  assert.equal(store.getMasterSessionId(), 'two');
  assert.equal(runtime.getTask(task.id).workerParentSessionId, 'two');
  assert.equal(activations.length, 1);
  assert.ok(runtime.guardMasterSubagentControl(candidates[0], { name: 'superagent_dispatch' }));
});

test('deleting a blocked Worker clears the question and broken link, then retry starts a new Worker', async t => {
  const { runtime, store, queue, pump, activations } = fixture(t);
  const { id } = queue();
  await pump();
  const child = store.getTask(id).workerSessionId;
  store.recordReport(id, { kind: 'blocked', summary: 'Choose', humanAction: 'Continue?', options: ['Yes', 'No'] });
  runtime.handleDeletedSessions(['main', child]);
  const [item] = store.getDecisionInbox();
  assert.equal(item.status, 'failed');
  assert.equal(item.humanAction, '');
  assert.deepEqual(item.decisionOptions, []);
  assert.equal(item.workerSessionId, null);
  assert.equal(store.getWorkerParent(child), null);
  assert.equal(store.countDeadRelays(), 2);
  await assert.rejects(runtime.decideTask(id, 'Yes'), { status: 409 });
  assert.equal(store.getTask(id).brief, 'Write report');
  runtime.setMasterSession('next');
  await pump();
  assert.equal(activations.length, 1);
  store.retryTask(id);
  await pump();
  assert.equal(activations.length, 2);
  assert.equal(runtime.getTask(id).workerParentSessionId, 'next');
});

test('an in-flight ready audit cannot complete a deleted Worker or its replacement', async t => {
  const { runtime, store, services, queue, pump } = fixture(t, { useDecisions: true });
  const sent = [];
  services.sessionController.prompt = async req => sent.push(req.sessionId);
  for (const retry of [false, true]) {
    const { id } = queue();
    await pump();
    const child = store.getTask(id).workerSessionId;
    const audit = Promise.withResolvers();
    runtime.setDecisionService({ decide: () => audit.promise });
    const report = runtime.handleWorkerReport(id, { kind: 'ready', summary: 'Stale result' });
    runtime.handleDeletedSessions([store.getMasterSessionId(), child]);
    runtime.setMasterSession('next-' + id);
    if (retry) {
      store.retryTask(id);
      await pump();
      assert.notEqual(store.getTask(id).workerSessionId, child);
    }
    audit.resolve(null);
    await assert.rejects(report, /任务状态已变化/);
    await pump();
    assert.equal(store.getTask(id).status, retry ? 'running' : 'failed');
    assert.deepEqual(store.getTaskWithReports(id).reports.map(r => r.kind), ['failed']);
    assert.deepEqual(sent, []);
  }
});

test('partial deletion releases only the confirmed running worker and requires an explicit retry', async t => {
  const { queue, pump, services, activations, store, runtime } = fixture(t);
  const [removed, completed, survivor] = [queue(), queue(), queue()];
  await pump();
  const child = id => store.getTask(id).workerSessionId;
  const original = child(removed.id);
  store.recordReport(completed.id, { kind: 'ready', summary: 'Done' });
  runtime.handleDeletedSessions([original, child(completed.id)]);
  await pump();
  assert.equal(store.getMasterSessionId(), 'main');
  assert.equal(store.getTask(completed.id).status, 'done');
  assert.equal(store.getTask(survivor.id).status, 'running');
  assert.equal(store.getTask(removed.id).status, 'failed');
  assert.equal(activations.length, 3);

  services.subagents.sendMessage = async () => { throw Object.assign(new Error('Deleted'), { code: 'NOT_FOUND' }); };
  store.retryTask(removed.id);
  await pump();
  assert.equal(activations.length, 4);
  assert.notEqual(child(removed.id), original);
  assert.equal(activations.at(-1).cwd, removed.cwd);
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
  assert.match(activations[1].prompt[0].text, /Write report/);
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
  store.queueMessageToWorker(task.id, 'first correction');
  store.queueMessageToWorker(task.id, 'second correction');
  store.queueMessageToWorker(task.id, 'internal nudge', { automatic: true });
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
  store.retryTask(task.id, 'latest note');
  await pump();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, activations[0].childId);
  assert.match(messages[0].text, /first correction\n\nsecond correction\n\nlatest note/);
  assert.doesNotMatch(messages[0].text, /Write report|internal nudge/);
  store.recordReport(task.id, { kind: 'ready', summary: 'Fixed' });
  store.retryTask(task.id);
  await pump();
  assert.doesNotMatch(messages[1].text, /correction|latest note/);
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

  renameSync(join(root, 'other'), project);
  store.retryTask(explicit.id, 'Check files first');
  await pump();
  assert.equal(activations[0].cwd, project);
  assert.match(activations[0].prompt[0].text, /Write report.*Check files first/s);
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
    assert.equal(store.db.prepare("SELECT status FROM effects WHERE kind='deliver_worker'").get().status, 'undelivered');
    if (code === 'NOT_RESUMABLE') {
      store.retryTask(task.id);
      await pump();
      assert.match(activations[1].prompt[0].text, /Write report.*follow up/s);
    }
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
  services.subagents.sendMessage = async () => { throw Object.assign(new Error('busy'), { code: 'CAPACITY_EXCEEDED' }); };
  await pump();
  assert.deepEqual({ ...delivery.get() }, { status: 'pending', attempts: 0 });
  const resolve = services.sessionController.resolveAgent;
  services.sessionController.resolveAgent = async () => { throw new Error('ETIMEDOUT'); };
  await pump();
  assert.deepEqual({ ...delivery.get() }, { status: 'pending', attempts: 1 });
  assert.equal(store.getTask(task.id).status, 'running');
  services.sessionController.resolveAgent = resolve;
  let calls = 0;
  services.subagents.sendMessage = async () => { calls++; throw new Error('ETIMEDOUT'); };
  store.db.prepare("UPDATE effects SET next_at = 0 WHERE kind = 'deliver_worker'").run();
  await pump();
  await pump();
  assert.equal(calls, 1);
  assert.match(store.getTask(task.id).error, /无法确认是否送达/);
  const sent = [];
  services.subagents.sendMessage = async (_parent, _id, content) => sent.push(content[0].text);
  store.retryTask(task.id);
  await pump();
  assert.doesNotMatch(sent[0], /follow up/);
});

for (const kind of ['launch_worker', 'deliver_worker']) {
  test(kind + ' stops after six pre-submission failures and requests a decision', async t => {
    const { queue, pump, services, store, activations, messages } = fixture(t);
    const task = queue();
    if (kind === 'deliver_worker') {
      await pump();
      store.queueMessageToWorker(task.id, 'check appendix');
    }
    const resolve = services.sessionController.resolveAgent;
    services.sessionController.resolveAgent = async () => { throw new Error('temporary outage'); };
    for (let i = 1; i <= 6; i++) {
      store.db.prepare('UPDATE effects SET next_at = 0 WHERE kind = ?').run(kind);
      await pump();
      if (i < 6) assert.notEqual(store.getTask(task.id).status, 'failed');
    }
    assert.equal(store.getTask(task.id).status, 'failed');
    assert.equal(store.getDecisionInbox()[0].id, task.id);
    assert.match(store.getTask(task.id).error, /连续 6 次/);
    assert.ok(!store.dueEffects(Infinity).some(effect => effect.kind === kind));
    services.sessionController.resolveAgent = resolve;
    store.retryTask(task.id);
    await pump();
    if (kind === 'deliver_worker') assert.match(messages[0].text, /check appendix/);
    else assert.match(activations[0].prompt[0].text, /Write report/);
  });
}

test('a timeout after requesting a new native child does not launch it twice', async t => {
  const { queue, pump, services, store } = fixture(t);
  const task = queue();
  let calls = 0;
  services.subagents.startActivation = async () => { calls++; throw new Error('ETIMEDOUT'); };
  await pump();
  assert.equal(store.getTask(task.id).status, 'failed');
  assert.ok(!store.dueEffects(Infinity).some(effect => effect.kind === 'launch_worker'));
  assert.equal(calls, 1);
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

test('a cancelled delivery and a failed Main relay cannot overwrite later task state', async t => {
  const { queue, pump, services, store, messages } = fixture(t);
  const task = queue();
  await pump();
  const send = services.subagents.sendMessage;
  services.subagents.sendMessage = async () => {
    store.cancelTask(task.id);
    store.retryTask(task.id, 'resume explicitly');
    throw new Error('late failure');
  };
  store.queueMessageToWorker(task.id, 'cancel this');
  await pump();
  assert.equal(store.getTask(task.id).status, 'queued');
  services.subagents.sendMessage = send;
  await pump();
  assert.match(messages[0].text, /resume explicitly/);
  assert.doesNotMatch(messages[0].text, /cancel this/);
  store.recordReport(task.id, { kind: 'ready', summary: 'Complete' });
  const relay = store.dueEffects().find(effect => effect.kind === 'relay_main');
  store.failEffect(relay.id, 'Main unavailable', { maxAttempts: 1 });
  assert.equal(store.getTask(task.id).status, 'done');
});

test('session-controller fallback sends the brief only to a fresh retry session', async t => {
  const { root, queue, pump, services, store } = fixture(t);
  delete services.subagents;
  const tools = [];
  const agent = {
    id: 'fallback',
    meta: { agentPreset: 'superagent-worker' },
    ctx: {
      tools: { register(tool) { tools.push(tool); }, getAll: () => tools },
      systemPrompt: { section() {} },
    },
  };
  services.sessionController.create = async () => ({ sessionId: agent.id });
  services.sessionController.resolveAgent = async id => ({ agent: id === agent.id ? agent : { id } });
  const prompts = [];
  services.sessionController.prompt = async req => {
    if (req.sessionId === 'fallback') prompts.push(req.content[0].text);
  };
  const project = join(root, 'project');
  mkdirSync(project);
  const task = queue({ cwd: project });
  renameSync(project, project + '.moved');
  await pump();
  renameSync(project + '.moved', project);
  store.retryTask(task.id);
  await pump();
  assert.match(prompts[0], /Write report/);
  store.recordReport(task.id, { kind: 'failed', summary: 'stopped' });
  store.retryTask(task.id, 'resume with care');
  await pump();
  assert.match(prompts[1], /resume with care/);
  assert.doesNotMatch(prompts[1], /Write report/);
});

test('a mismatched retry receipt cannot trigger a second native activation', async t => {
  const { queue, pump, services, store, activations } = fixture(t);
  const task = queue();
  await pump();
  store.recordReport(task.id, { kind: 'failed', summary: 'Interrupted' });
  let disposed = false;
  services.subagents.sendMessage = async () => ({
    childId: 'unexpected',
    dispose() { disposed = true; },
  });
  store.retryTask(task.id);
  await pump();
  assert.ok(disposed);
  assert.equal(activations.length, 1);
  assert.match(store.getTask(task.id).error, /无法确认是否送达/);
});

test('relay_main marks effect dead and exposes undeliveredRelays when master session is missing', async t => {
  const { queue, pump, services, store, runtime } = fixture(t);
  const task = queue();
  await pump();
  store.recordReport(task.id, { kind: 'ready', summary: 'Finished cleanly' });
  const relay = store.dueEffects().find(effect => effect.kind === 'relay_main');
  assert.ok(relay);
  services.sessionController.resolveAgent = async () => ({ error: { code: 'session/not-found' } });
  await pump();
  const row = store.db.prepare('SELECT status, last_error FROM effects WHERE id = ?').get(relay.id);
  assert.equal(row.status, 'dead');
  assert.match(row.last_error, /主对话不存在/);
  assert.equal(store.countDeadRelays(), 1);
  assert.equal(store.listDeadRelays()[0].id, relay.id);
  assert.equal(runtime.getStatusSummary().undeliveredRelays, 1);
  assert.equal((await runtime.getOverview()).undeliveredRelays, 1);
  assert.equal(store.getTask(task.id).status, 'done');
});


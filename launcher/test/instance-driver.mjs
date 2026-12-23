// Loaded inside a real Web profile with a synthetic provider.
import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { send } from '../../packages/learn-anything/test/boot/driver/session.mjs';

export const inject = ['sessionController', 'workspaceRegistry', 'agents', 'agentDefaultModel'];

async function check(ctx) {
  await ctx.get('loader')?.await();
  const connection = ctx.get('connection');
  async function post(path, body = {}) {
    const request = new Request('http://localhost/api/corilo-superagent/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await connection.createSharedFetchHandler('/api').fetch(request, connection.browserPeer);
    const data = await result.json();
    assert.ok(data.ok, JSON.stringify(data.error));
    return data.value;
  }
  const main = await post('master/ensure');
  const root = process.env.CORILO_INSTANCE_ROOT;
  const { agent: coordinator } = await ctx.sessionController.resolveAgent(main.sessionId);
  assert.equal(coordinator.session.header.cwd, join(root, 'workspace'));
  const restored = process.env.TEST_RESTORE === '1';
  const memory = await post('memory/read');
  if (restored) assert.match(memory.content, /Synthetic memory/);
  else await post('memory/write', { content: 'Synthetic memory', expectedRevision: memory.revision });
  assert.equal((await post('master/ensure')).sessionId, main.sessionId);
  const topics = ctx.get('learningTopics');
  const { topicId } = restored ? topics.list()[0] : topics.create('Math', 'test-topic');
  const tutor = await topics.open({ topicId, mode: 'resume', requestId: restored ? 'reopen' : 'test-session', signal: new AbortController().signal });
  const { agent } = await ctx.sessionController.resolveAgent(tutor.sessionId);
  await agent.whenIdle();
  const cwd = join(process.env.CORILO_INSTANCE_ROOT, 'learning', topicId);
  assert.equal(agent.session.header.cwd, cwd);
  const sessions = { main: main.sessionId, tutor: tutor.sessionId, topicId };
  if (restored) {
    const { taskId, ...saved } = JSON.parse(readFileSync(process.env.TEST_SESSIONS));
    assert.deepEqual(sessions, saved);
    assert.equal((await topics.summary(topicId)).total, 2);
    assert.match(readFileSync(join(cwd, 'lesson.md'), 'utf8'), /Count rows/);
    const task = await post('tasks/read', { id: taskId });
    assert.equal(task.cwd, join(root, 'assistant/tasks', taskId));
    assert.equal(readFileSync(join(task.cwd, task.artifacts[0].path), 'utf8').trim(), 'Worker wrote report.md');
    await post('tasks/retry', { id: taskId });
    await verifyReport(taskId, 'continued.md');
    return;
  }
  writeFileSync(join(cwd, 'lesson.md'), '# Aggregate functions\nCount rows in a table.');
  await send(agent, 'Study aggregate functions.');
  assert.equal((await topics.summary(topicId)).total, 2);
  const { id } = await post('tasks/dispatch', { title: 'Report', brief: 'Write the report.' });
  await verifyReport(id, 'report.md');
  const dir = join(root, 'assistant/tasks', id);
  renameSync(dir, dir + '.moved');
  try {
    await post('tasks/message', { id, message: 'Continue the report in continued.md.' });
    const failed = await waitForTask(id);
    assert.equal(failed.status, 'failed');
    assert.ok(failed.error.includes(dir));
  } finally {
    renameSync(dir + '.moved', dir);
  }
  await coordinator.whenIdle();
  writeFileSync(process.env.TEST_SESSIONS, JSON.stringify({ ...sessions, taskId: id }));

  async function waitForTask(id) {
    const deadline = Date.now() + 20_000;
    let task;
    do {
      await delay(150);
      task = await post('tasks/read', { id });
    } while (['running', 'queued'].includes(task.status) && Date.now() < deadline);
    return task;
  }

  async function verifyReport(id, name) {
    const task = await waitForTask(id);
    assert.equal(task.status, 'done', task.lastSummary);
    assert.equal(task.cwd, join(root, 'assistant/tasks', id));
    assert.equal(task.artifacts.at(-1)?.path, name);
    assert.equal(readFileSync(join(task.cwd, name), 'utf8').trim(), 'Worker wrote ' + name);
  }
}

export function apply(ctx) {
  const exit = ctx.get('appExit');
  check(ctx).then(() => exit(0), error => { console.error(error); exit(1); });
}

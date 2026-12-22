// Loaded inside a real Web profile with a synthetic provider.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
    assert.deepEqual(sessions, JSON.parse(readFileSync(process.env.TEST_SESSIONS)));
    assert.equal((await topics.summary(topicId)).total, 2);
    assert.match(readFileSync(join(cwd, 'lesson.md'), 'utf8'), /Count rows/);
    return;
  }
  writeFileSync(process.env.TEST_SESSIONS, JSON.stringify(sessions));
  writeFileSync(join(cwd, 'lesson.md'), '# Aggregate functions\nCount rows in a table.');
  await send(agent, 'Study aggregate functions.');
  assert.equal((await topics.summary(topicId)).total, 2);
}

export function apply(ctx) {
  const exit = ctx.get('appExit');
  check(ctx).then(() => exit(0), error => { console.error(error); exit(1); });
}

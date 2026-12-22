import test from 'node:test';
import assert from 'node:assert/strict';
import { isCancelDecision, decisionLabel } from '../src/decision.js';
import { artifactTarget } from '../src/client/artifact.js';
import { setClientLocale, userError } from '../src/client/api.js';
import { pollDelay } from '../src/client/status-store.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

test('static decisions and failures use idle polling even with a populated inbox', () => {
  assert.equal(pollDelay(0), 15_000);
  assert.equal(pollDelay(undefined), 15_000);
  assert.equal(pollDelay(2), 5_000);
});

test('localized choices preserve stored options, including legacy cancellation', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const raw of ['取消任务', 'Cancel task', ' CANCEL TASK ']) {
    assert.equal(isCancelDecision(raw), true);
    assert.equal(decisionLabel(raw, k => en[k]), 'Cancel task');
    assert.equal(decisionLabel(raw, k => zh[k]), '取消任务');
  }
  for (const raw of ['继续执行', 'Do not cancel task', 'Cancel', '取消任务吗？']) {
    assert.equal(isCancelDecision(raw), false);
    assert.equal(decisionLabel(raw, k => en[k]), raw);
  }
  setClientLocale('en');
  const conflict = { code: 'superagent/409', message: '任务已改变' };
  assert.match(userError(conflict), /changed/);
  assert.match(userError({message: '不能打开主对话'}, 'master/ensure'), /Main chat/);
  setClientLocale('zh');
  assert.equal(userError(conflict), conflict.message);
  setClientLocale('');
});

test('artifact addresses use the original task workspace and encode individual file names', () => {
  const task = { cwd: '/workspace/a', workerParentSessionId: 'old/main' };
  for (const raw of ['report #1?.md', './report #1?.md', '/workspace/a/report #1?.md']) {
    assert.deepEqual(artifactTarget(raw, task, 'new-main'), {
      sessionId: 'old/main',
      address: 'dsh-resource://file/session/old%2Fmain//workspace/a/report%20%231%3F.md',
    });
  }
  assert.equal(artifactTarget('C:\\work\\notes.txt', { cwd: 'C:\\work' }, 'main').address,
    'dsh-resource://file/session/main/C:/work/notes.txt');
  assert.equal(artifactTarget('https://example.org/doc', task).href, 'https://example.org/doc');
  assert.equal(artifactTarget('notes.md', {}), null);
  for (const path of ['../notes', '/workspace/ab/other', 'a/../secret', 'a\\..\\secret',
    'javascript:alert(1)', 'data:text/plain,hi', 'file:///etc/hosts', '//other/file', 'https://a:b@example.com/']) {
    assert.equal(artifactTarget(path, task), null, path);
  }
});

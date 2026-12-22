import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectLocale, dictionaries, uiError, uiText } from '../client/i18n.mjs';

test('both locales cover the same UI keys and preserve interpolation parameters', () => {
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort());
  for (const [key, translation] of Object.entries(dictionaries.en)) {
    assert.ok(translation.trim(), key);
    assert.deepEqual(translation.match(/\{\w+\}/g)?.sort() ?? [], dictionaries.zh[key].match(/\{\w+\}/g)?.sort() ?? [], key);
  }
});

test('language switches translate stored UI keys while retaining user text verbatim', () => {
  let active = 'en', registered;
  const service = {
    register(namespace, values) { assert.equal(namespace, 'corilo-todos'); registered = values; return () => { registered = undefined; }; },
    bind() { return (key, params) => registered[active][key].replace(/\{(\w+)\}/g, (whole, name) => params?.[name] ?? whole); },
  };
  const dispose = connectLocale(service);
  assert.equal(uiText('待办'), 'Todos');
  assert.equal(uiText('回收站'), 'Trash');
  assert.equal(uiError('清单内仍有任务，请先移出后再删除'), 'This list still has tasks. Move them out before deleting.');
  assert.equal(uiError('internal-task-45: missing', '打开失败'), dictionaries.en['打开失败']);
  assert.equal(uiText('{count} 条待办提醒已到期', { count: 5 }), '5 task reminders are due');
  const notice = '任务连接失败，请刷新';
  assert.equal(uiText(notice), 'Could not connect to tasks. Refresh the page.');
  assert.equal(uiText('完成：{title}', { title: '保存' }), 'Complete: 保存');
  assert.equal(uiText('自定义任务内容'), '自定义任务内容');
  active = 'zh';
  assert.equal(uiText(notice), notice);
  assert.equal(uiText('完成：{title}', { title: 'Save' }), '完成：Save');
  dispose();
  assert.equal(registered, undefined);
});

#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProfile } from './profile.mjs'
import { map, resume, simulate } from './fixtures.mjs'

const learningTools = [
  'learn_map', 'learn_note', 'learn_review', 'learn_visual', 'learn_question', 'learn_feedback',
  'ingest_material', 'material_list', 'material_search', 'material_read',
  // Real DSH provides terminalController and subagents, so F4/F5 tools register too.
  'learn_terminal_list', 'learn_terminal_read', 'material_preread', 'learn_apprentice',
]
// Feed the model-visible revision from the preceding tool result back through
// the real DSH argument schema. This also checks that the host forwards it.
function lastRevision(request) {
  return JSON.stringify(request.messages.at(-1)).match(/expected=([a-f0-9]{64})/)?.[1]
}
const reminderTime = new Date(Date.now() + 3600000).toISOString().slice(11, 16)
const plan = [
  { name: 'learn_map', input: { action: 'read' }, expect: /尚无课程/ },
  { name: 'write', input: { file_path: '.learn/blocked.txt', content: 'refuse' }, blocked: true },
  { name: 'edit', input: { file_path: '.learn/probe.txt', old_string: 'intact', new_string: 'changed' }, blocked: true },
  { name: 'bash', input: { command: 'printf blocked > .learn/blocked-shell.txt', description: 'Check the record guard' }, blocked: true },
  { name: 'bash', input: {
    command: 'node -e "const db=new (require(\'node:sqlite\').DatabaseSync)(\':memory:\'); console.log(db.prepare(\'select count(*) as orders from (select 1 where 0)\').get())"',
    description: 'Count rows in an empty SQL table',
  }, expect: /orders: 0/ },
  { name: 'ingest_material', input: { path: 'aggregate.md' }, expect: /已导入/ },
  { name: 'material_list', input: {}, expect: /aggregate\.md/ },
  { name: 'material_search', input: { query: 'aggregate' }, expect: /m-[a-z0-9]+#\d+/ },
  { name: 'material_read', input: request => ({ blocks: [JSON.stringify(request.messages).match(/m-[a-z0-9]+#\d+/)?.[0]] }), expect: /MATERIAL_ONLY/ },
  { name: 'learn_map', input: map, expect: /expected=[a-f0-9]{64}/ },
  { name: 'learn_map', input: request => ({
    ...map, expected: lastRevision(request),
    capstone: { task: 'Test both tables', criteria: [{ id: 'visitor', text: 'Includes guests' }] },
  }) },
  { name: 'learn_note', input: { action: 'save', kpId: 'count', intuition: 'Count orders.' }, expect: /expected=[a-f0-9]{64}/ },
  { name: 'learn_note', input: request => ({
    action: 'save', kpId: 'count', expected: lastRevision(request), intuition: 'COUNT(*) includes guests.',
  }) },
  { name: 'learn_visual', input: simulate },
  { name: 'learn_review', input: {
    action: 'record', kpId: 'count', kind: 'transfer', source: 'learner_action',
    summary: 'Counted all guest visits in a new table', requestId: 'transfer-1',
  } },
  { name: 'learn_map', input: { action: 'update', resume } },
  { name: 'learn_review', input: { action: 'due' } },
  { name: 'learn_review', input: { action: 'remind', time: reminderTime } },
]

for (const useDecisions of [false, true]) {
  const work = mkdtempSync(join(tmpdir(), 'learn-boot-'))
  try {
    const { log, requests } = await runProfile({
      work, driver: join(import.meta.dirname, 'driver/index.js'), useDecisions, archive: process.env.LEARN_ANYTHING_ARCHIVE,
      env: { TZ: 'UTC', EXPECT_DECISIONS: useDecisions ? '1' : '0', EXPECT_REMINDER_TIME: reminderTime }, mock: { plan },
    })
    assert.match(log, /Tutor host checks passed/)
    const tutor = requests.filter(r => r.tools?.some(t => t.name === 'learn_map'))
    assert.ok(tutor.length, 'No tutor requests reached the model')
    assert.ok(requests.every(r => r.model === 'deepseek-flash'), 'Expected deepseek-flash in all requests')
    const tools = tutor[0].tools.map(t => t.name)
    assert.deepEqual(new Set(tools.filter(t => /^(learn_|ingest_|material_)/.test(t))), new Set(learningTools))
    for (const name of new Set([...plan.map(step => step.name), 'present', 'ask_user_question'])) {
      assert.ok(tools.includes(name), 'Tutor is missing ' + name)
    }
    assert.match(JSON.stringify(tutor[0].system), /学习导师/)
    for (const tool of ['ask_user_question', 'learn_question', 'learn_feedback']) {
      assert.ok(JSON.stringify(tutor[0].system).includes(tool), tool)
    }
    assert.match(JSON.stringify(tutor[0].messages), /Time sampled while preparing turn/)
    assert.ok(tutor.some(r => JSON.stringify(r.messages).includes('boot-only scheduled reminder')))
    for (const request of tutor) assert.doesNotMatch(JSON.stringify(request.messages), /learnStats|learnVisual|boot-only paused reminder/)
    const results = tutor.flatMap(r => r.messages.at(-1).content).filter(b => b.type === 'tool_result')
    assert.equal(results.length, plan.length)
    for (const [i, result] of results.entries()) {
      const { name, blocked, expect } = plan[i]
      const text = JSON.stringify(result.content)
      if (blocked) {
        assert.ok(result.is_error, 'Blocked ' + name + ' must be a tool error')
        assert.match(text, /\.learn\//)
      } else if (name === 'bash' && result.is_error && process.env.LEARN_REQUIRE_SANDBOX !== '1') {
        // A host without an OS sandbox must refuse, never run unconfined.
        assert.match(text, /no sandbox backend is usable.*refusing to run the command unconfined/)
        console.log('DSH refused unconfined execution. Sandboxed SQL unavailable on this host.')
      } else {
        assert.ok(!result.is_error, name + ' failed: ' + text)
        if (expect) assert.match(text, expect)
        if (name === 'bash') console.log('Sandboxed SQLite empty-table check passed.')
      }
    }
    console.log('DSH Web boot passed with mock model, useDecisions=' + useDecisions + ', ' + results.length + ' calls.')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

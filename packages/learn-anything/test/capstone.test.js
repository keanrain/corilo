import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseView } from '../src/host/render.js'
import * as store from '../src/host/store.js'
import { courseSave, courseGet, learnStatus, kpDefineModels, verificationRecord, kpSkip } from '../src/host/tools.js'
import { readOutline, saveOutline } from '../src/host/tools/course.js'
import { assessVerification } from './helpers/assessment.js'

const plan = {
  goal: '独立核对付款报表', status: 'planning',
  chapters: [{ title: '付款记录', kps: [{ id: 'paid', title: '付款成功的状态码', kind: 'information' }] }],
}
const task = {
  capstoneTask: '从新报表筛选成功付款的记录',
  acceptanceCriteria: ['保留成功付款的订单', '排除取消的订单'],
}

async function workspace(t, legacy = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-capstone-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  if (legacy) {
    await mkdir(store.paths(cwd).root)
    await writeFile(store.paths(cwd).course, '{}')
  }
  return { cwd, now: () => new Date('2026-11-16T08:00:00Z'), assessVerification }
}

function checkTask(value, expected = task) {
  assert.equal(value.capstoneTask, expected.capstoneTask)
  assert.deepEqual(value.acceptanceCriteria, expected.acceptanceCriteria)
}

for (const legacy of [false, true]) {
  test(`optional task survives activation in ${legacy ? 'legacy JSON' : 'SQLite'} without changing old courses or carrying over to a new goal`, async (t) => {
    const env = await workspace(t, legacy)
    await courseSave.execute(plan, env)
    const old = await store.requireCourse(env.cwd)
    checkTask(old, {})
    assert.doesNotMatch(await learnStatus.execute({}, env), /终局任务|验收标准/)
    checkTask((await readOutline(env.cwd)).view, {})
    assert.deepEqual(await store.requireCourse(env.cwd), old)
    assert.equal(await store.backend(env.cwd), legacy ? 'legacy' : 'sqlite')

    const saved = await courseSave.execute({
      ...plan, capstoneTask: ' ' + task.capstoneTask, acceptanceCriteria: task.acceptanceCriteria.map((item) => item + ' '),
    }, env)
    checkTask(parseView(saved))
    assert.match(saved, /终局任务.*从新报表/)
    checkTask(parseView(await courseSave.execute({ ...plan, status: 'active' }, env)))
    checkTask(await store.requireCourse(env.cwd))
    checkTask(parseView(await courseGet.execute({}, env)))
    const status = await learnStatus.execute({}, env)
    for (const line of [task.capstoneTask, ...task.acceptanceCriteria]) assert.ok(status.includes(line))
    assert.match(status, /知识点达标 0\/1，跳过 0 项/)
    assert.match(status, /当前知识点：付款成功的状态码/)
    await courseSave.execute({ ...plan, goal: '独立核对退款报表' }, env)
    checkTask(await store.requireCourse(env.cwd), {})
    assert.equal(await store.backend(env.cwd), legacy ? 'legacy' : 'sqlite')
  })
}

test('task and criteria are validated together before writing knowledge points', async (t) => {
  const env = await workspace(t)
  await courseSave.execute({ ...plan, ...task }, env)
  const before = await readOutline(env.cwd)
  const chapters = [{ title: '新章节', kps: [{ id: 'other', title: '新知识点', kind: 'knowledge' }] }]
  for (const invalid of [
    { capstoneTask: '缺少标准' }, { acceptanceCriteria: ['缺少任务'] },
    ...[' ', null, 1, '字'.repeat(301)].map((capstoneTask) => ({ ...task, capstoneTask })),
    ...['标准', [], [' '], [false], ['重复', ' 重复'], ['字'.repeat(201)], ['1', '2', '3', '4', '5', '6']]
      .map((acceptanceCriteria) => ({ ...task, acceptanceCriteria })),
  ]) {
    await assert.rejects(courseSave.execute({ ...plan, chapters, ...invalid }, env), /capstoneTask|acceptanceCriteria/)
  }
  assert.equal((await readOutline(env.cwd)).revision, before.revision)
  assert.equal(await store.readJson(store.paths(env.cwd).kp('other'), null), null)
})

test('planning editor can set and clear the task, retaining revision checks and locking on activation', async (t) => {
  const env = await workspace(t)
  await courseSave.execute(plan, env)
  const initial = await readOutline(env.cwd)
  const edit = ({ view, revision }, patch) => saveOutline(env.cwd, {
    expected: revision, chapters: view.chapters, status: 'planning', ...patch,
  }, env.now)
  await assert.rejects(edit(initial, { capstoneTask: '无标准' }), { status: 400 })
  const withTask = await edit(initial, task)
  checkTask(withTask.view)
  assert.notEqual(withTask.revision, initial.revision)
  await assert.rejects(edit(initial, task), { status: 409 })
  const cleared = await edit(withTask, { capstoneTask: '', acceptanceCriteria: [] })
  checkTask(cleared.view, {})
  const active = await edit(await edit(cleared, task), { status: 'active' })
  checkTask(active.view)
  await assert.rejects(edit(active, { capstoneTask: '', acceptanceCriteria: [] }), /locked/)
  checkTask(await store.requireCourse(env.cwd))
})

test('skipping a point leaves both mastery and the independent task unverified', async (t) => {
  const env = await workspace(t)
  await courseSave.execute({ ...plan, ...task, status: 'active' }, env)
  await kpSkip.execute({ kpId: 'paid', skipped: true }, { ...env, userTexts: () => ['跳过付款成功的状态码'] })
  const status = await learnStatus.execute({}, env)
  assert.match(status, /知识点达标 0\/1，跳过 1 项/)
  assert.match(status, /终局验收需在会话中/)
  assert.deepEqual(await store.readJsonl(store.paths(env.cwd).verifications), [])
})

test('mastered knowledge and a closed course do not award independent task credit', async (t) => {
  const env = await workspace(t)
  await courseSave.execute({ ...plan, ...task, status: 'active' }, env)
  await kpDefineModels.execute({ kpId: 'paid', facts: [{ prompt: '付款成功的状态码？', answer: 'P' }] }, env)
  for (const question of ['付款成功状态码？', '已成功付款的标记？']) {
    await verificationRecord.execute({ kpId: 'paid', question, questionType: 'recall', answer: 'P', verdict: 'correct' }, env)
  }
  const evidence = await store.readJsonl(store.paths(env.cwd).verifications)
  assert.equal(evidence.length, 2)
  await courseSave.execute({ ...plan, status: 'done', capstonePassed: true }, env)
  const status = await learnStatus.execute({}, env)
  assert.match(status, /知识点达标 1\/1，跳过 0 项/)
  assert.match(status, /终局验收需在会话中/)
  assert.match(status, /新情境.*独立完成终局任务/)
  assert.doesNotMatch(status, /终局验收已?通过/)
  assert.equal((await store.requireCourse(env.cwd)).capstonePassed, undefined)
  assert.deepEqual(await store.readJsonl(store.paths(env.cwd).verifications), evidence)
})

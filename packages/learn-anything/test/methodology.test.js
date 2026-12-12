import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as store from '../src/host/store.js'
import { validateComparison, conceptCompareView } from '../src/host/concept-compare.js'
import { ConceptCompareCard } from '../src/client/concept-compare.js'
import { forgottenExamples, examplePracticeText, grade, emptyReviews } from '../src/host/review.js'
import { courseGet, courseSave, diagnosisRecord, kpDefineModels, kpSetPhase, learnStatus, reviewDue, verificationRecord } from '../src/host/tools.js'
import { quizShowTool } from '../src/host/quiz.js'
import { formatQuizAnswer } from '../src/quiz/answer.js'
import { readTargetMap, saveTargetMap } from '../src/host/target-edit.js'
import { editModels } from '../src/client/target-editor.js'
import { parseView } from '../src/host/render.js'
import { assessVerification, evidence } from './helpers/assessment.js'

const comparison = {
  left: '正方形', right: '矩形', relation: 'subset',
  features: [{ feature: '四边等长', left: '必需', right: '非必需' }],
  examples: [{ input: '边长 2 的正方形', left: true, right: true, reason: '同时满足两种定义' }, { input: '长 3 宽 2 的矩形', left: false, right: true, reason: '相邻边不等长' }],
}
async function workspace(run) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-methodology-'))
  const env = { cwd, now: () => new Date('2026-11-16T08:00:00Z'), assessVerification }
  try {
    await courseSave.execute({ goal: '几何', status: 'active', learner: {}, chapters: [{ title: '形状', kps: [{ id: 'shape', title: '四边形', kind: 'knowledge' }] }] }, env)
    await kpDefineModels.execute({ kpId: 'shape', models: [{ id: 'a', type: 'discriminative', concept: '正方形', reference: '四边相等且四角直角' }] }, env)
    await run(env)
  } finally { await rm(cwd, { recursive: true, force: true }) }
}

test('concept confusion requires a valid comparison before persisting diagnosis or phase', async () => workspace(async (env) => {
  const args = { kpId: 'shape', modelId: 'a', findings: [{ type: 'concept-confusion', evidence: '将长方形称为正方形' }] }
  await assert.rejects(diagnosisRecord.execute(args, env), /requires comparison/)
  assert.deepEqual(await store.readJsonl(store.paths(env.cwd).diagnoses), [])
  assert.equal((await store.requireKp(env.cwd, 'shape')).models[0].phase, 'assess')
  const result = await diagnosisRecord.execute({ ...args, comparison }, env)
  assert.equal(parseView(result).view, 'concept-compare')
  assert.equal((await store.requireKp(env.cwd, 'shape')).models[0].phase, 'prescribe')
  assert.deepEqual((await store.readJsonl(store.paths(env.cwd).diagnoses))[0].comparison, comparison)
}))

test('comparison rejects contradictions and incomplete matrices; all relations render safely', () => {
  assert.throws(() => validateComparison({ ...comparison, relation: 'disjoint' }), /contradicts/)
  assert.throws(() => validateComparison({ ...comparison, features: [] }), /feature/)
  assert.throws(() => validateComparison({ ...comparison, examples: [{ ...comparison.examples[0], left: 'yes' }, comparison.examples[1]] }), /booleans/)
  for (const relation of ['equal', 'subset', 'superset', 'overlap', 'disjoint']) {
    const value = { ...comparison, relation, examples: relation === 'equal' ? [comparison.examples[0], { ...comparison.examples[0], input: '另一个共同例子' }] : relation === 'superset' ? comparison.examples.map((e) => ({ ...e, left: e.right, right: e.left })) : relation === 'disjoint' ? [{ ...comparison.examples[0], right: false }, comparison.examples[1]] : comparison.examples }
    const view = parseView(conceptCompareView({ id: 'shape', title: '<script>bad()</script>' }, { id: 'a' }, validateComparison(value)))
    const html = renderToStaticMarkup(createElement(ConceptCompareCard, { view }))
    assert.match(html, /<svg/)
    assert.match(html, /<table/)
    assert.match(html, /四边等长/)
    assert.doesNotMatch(html, /<script>/)
  }
})

test('forgotten examples retain evidence and expose only checked previously-correct model examples', () => {
  const model = { id: 'a', targetMap: { examples: [
    { id: 'ok', tag: 'v', checked: true, verificationId: 'good', input: 'old', output: 'answer' },
    { id: 'wrong', tag: 'v', checked: true, verificationId: 'wrong' },
    { id: 'unchecked', tag: 'v', verificationId: 'good' },
    { id: 'current', tag: 'v', checked: true, verificationId: 'current' },
    { id: 'other', tag: 'v', checked: true, verificationId: 'other' },
    { id: 'untrusted', tag: 'v', checked: true, verificationId: 'untrusted' },
  ] } }
  const before = JSON.stringify(model)
  const examples = forgottenExamples(model, [
    { id: 'good', modelId: 'a', verdict: 'correct', evidence: evidence() },
    { id: 'wrong', modelId: 'a', verdict: 'wrong', evidence: evidence() },
    { id: 'current', modelId: 'a', verdict: 'correct', evidence: evidence() },
    { id: 'untrusted', modelId: 'a', verdict: 'correct', evidence: {} },
    { id: 'other', modelId: 'b', verdict: 'correct', evidence: evidence() },
  ], 'current')
  assert.deepEqual(examples.map((e) => e.id), ['ok'])
  assert.equal(JSON.stringify(model), before)
  assert.match(examplePracticeText(examples), /purpose 设为 practice/)
})

test('a failed scheduled review returns old examples for practice immediately and when due again', async () => workspace(async (env) => {
  await verificationRecord.execute({ kpId: 'shape', modelId: 'a', question: '旧正例问题', questionType: 'discriminate-pos', answer: '是', verdict: 'correct', expected: { output: '是正方形' } }, env)
  const reviews = emptyReviews()
  grade(reviews, { id: 'shape/a', kpId: 'shape', modelId: 'a' }, 3, env.now())
  await store.writeJson(store.paths(env.cwd).reviews, reviews)
  const result = await verificationRecord.execute({ kpId: 'shape', modelId: 'a', question: '新问题', questionType: 'discriminate-neg', answer: '是', verdict: 'wrong' }, env)
  assert.match(result, /relearning-reference/)
  assert.match(result, /旧正例问题/)
  assert.equal((await store.requireKp(env.cwd, 'shape')).models[0].phase, 'assess')
  assert.equal((await store.requireKp(env.cwd, 'shape')).models[0].targetMap.examples[0].tag, 'v')
  env.now = () => new Date('2030-01-01T00:00:00Z')
  const due = await reviewDue.execute({}, env)
  assert.match(due, /relearning-reference/)
  assert.match(due, /旧正例问题/)
  assert.match(due, /正式验证仍须另出实质新情境/)
}))

// Exercise the examples the tutor actually reads against the live host tools.
async function skillExample(name) {
  const skill = await readFile(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8')
  const sample = skill.match(/```json\n([\s\S]+?)\n```/u)
  assert.ok(sample, `${name} should include a runnable example`)
  return JSON.parse(sample[1])
}

test('kickoff leaves a quick question untracked and activates the skeleton in one confirmation', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-kickoff-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = { cwd, now: () => new Date('2026-11-16T08:00:00Z') }
  const paths = store.paths(cwd)
  await learnStatus.execute({}, env)
  assert.equal(await store.readJson(paths.course, null), null)
  assert.deepEqual(await store.readJsonl(paths.diagnoses), [])

  const draft = await skillExample('kickoff')
  await courseSave.execute(draft, env)
  const plan = parseView(await courseGet.execute({}, env))
  assert.equal(plan.status, 'planning')
  assert.deepEqual(plan.resources, [])
  const steps = plan.chapters.flatMap((chapter) => chapter.kps)
  assert.deepEqual(steps.filter((kp) => kp.estMinutes).map((kp) => kp.id), steps.slice(0, 2).map((kp) => kp.id))
  const active = parseView(await courseSave.execute({ ...draft, status: 'active' }, env))
  assert.equal(active.status, 'active')
  assert.deepEqual(active.chapters, plan.chapters)
  assert.match(await learnStatus.execute({}, env), new RegExp(steps[0].title, 'u'))
})

test('the learn-loop probe works without self-report and cannot create a grade', async () => workspace(async (env) => {
  const quiz = await skillExample('learn-loop')
  const view = parseView(await quizShowTool.execute(quiz, { agent: { session: { header: { cwd: env.cwd } } } }))
  assert.equal(view.purpose, 'practice')
  assert.equal(view.question, quiz.question)
  const answer = formatQuizAnswer({ id: view.id, purpose: view.purpose, title: '付款人数', answers: [{ prompt: '有几位付款人？', value: '两位' }] })
  await assert.rejects(verificationRecord.execute({ kpId: 'shape', modelId: 'a', question: view.question,
    questionType: 'contrast', answer }, env), /理解练习/)
  assert.deepEqual(await store.readJsonl(store.paths(env.cwd).verifications), [])
  assert.equal((await store.requireKp(env.cwd, 'shape')).models[0].phase, 'assess')
}))

test('an explanation goal accepts direct editor notes for verification without crediting mastery', async () => workspace(async (env) => {
  const target = { kpId: 'shape', modelId: 'a' }
  await diagnosisRecord.execute({ ...target, findings: [{ type: 'on-track', evidence: '四边相等且四角直角，符合' }] }, env)
  await kpSetPhase.execute({ ...target, phase: 'build', reason: '核对判别条件' }, env)
  const verify = { ...target, phase: 'verify', reason: '检验独立辨认' }
  await assert.rejects(kpSetPhase.execute(verify, env), /编辑我的理解/)
  const current = await readTargetMap(env.cwd, target.kpId)
  const models = editModels(current.view)
  models[0].statement = '四条边等长、四个角都是直角的四边形。'
  await saveTargetMap(env.cwd, { kpId: target.kpId, expected: current.revision, models })
  await kpSetPhase.execute(verify, env)
  const [model] = (await store.requireKp(env.cwd, target.kpId)).models
  assert.equal(model.targetMap.statement.entry, 'direct-edit')
  assert.equal(model.targetMap.statement.text, models[0].statement)
  assert.equal(model.phase, 'verify')
  assert.equal(model.mastery, 'none')
  assert.deepEqual(await store.readJsonl(store.paths(env.cwd).verifications), [])
}))

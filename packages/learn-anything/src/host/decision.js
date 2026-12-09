/**
 * Optional fast decision layer over Google Gemini Decisions API (`POST /v1beta/decisions`).
 * Strictly optional and fail-safe: missing env keys, low confidence, timeouts, or HTTP
 * failures fall back cleanly to local heuristics or the existing generative examiner/BM25 path.
 */
import { createHash } from 'node:crypto'
import { QUESTION_TYPES } from './mastery.js'
import { ATTRIBUTION_LABEL } from './tools/shared.js'
import { readPreferences, readGlobalPreferences, resolveStoredDecisionApiKey, validateDecisionEndpoint, validatePreferences } from './settings.js'

const fail = (message, status = 502) => Object.assign(new Error(message), { status })

export async function callDecisions({ input, questions, config, signal, fetchImpl = globalThis.fetch }) {
  const apiKey = config?.apiKey ?? (await resolveStoredDecisionApiKey()).apiKey
  if (!apiKey) return null
  if (typeof fetchImpl !== 'function') return null
  const endpoint = validateDecisionEndpoint(config.endpoint, { allowLocalEndpoint: Boolean(config.allowLocalEndpoint) })
  const timeoutMs = config.timeoutMs ?? 2500
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const started = Date.now()
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({ model: config.model || 'gemini-decision-1', input, questions }),
    signal: combined,
  })
  const rawText = await response.text()
  if (!response.ok) {
    let detail = ''
    try { detail = String(JSON.parse(rawText)?.error?.message ?? '').replace(/\s+/g, ' ').slice(0, 200) } catch {}
    if (detail && apiKey) detail = detail.split(apiKey).join('***')
    throw fail(`Decisions API HTTP ${response.status}${detail ? `: ${detail}` : ''}`, 502)
  }
  let data
  try { data = JSON.parse(rawText) } catch { throw fail('Decisions API returned invalid JSON', 502) }
  if (!data || typeof data.answers !== 'object' || data.answers === null) {
    throw fail('Decisions API returned incomplete answers', 502)
  }
  return { answers: data.answers, usage: data.usage ?? null, latencyMs: Date.now() - started, rawText }
}

export async function testDecisionConnection(cwd, overrides = {}, { signal, fetchImpl, allowLocalEndpoint } = {}) {
  const saved = cwd ? await readPreferences(cwd, { allowLocalEndpoint }) : await readGlobalPreferences({ allowLocalEndpoint })
  const merged = validatePreferences({
    ...saved,
    decision: { ...saved.decision, ...(overrides ?? {}) },
  }, { allowLocalEndpoint })
  const { apiKey } = await resolveStoredDecisionApiKey()
  if (!apiKey) throw Object.assign(new Error('请先在学习设置中配置 API Key'), { status: 400 })
  const result = await callDecisions({
    input: '2 + 2 = 4',
    questions: {
      sanity: { type: 'noul', instructions: 'Is the arithmetic statement mathematically true?' },
    },
    config: { ...merged.decision, apiKey, allowLocalEndpoint },
    signal,
    fetchImpl,
  }).catch((error) => {
    if (error.status) throw error
    if (signal?.aborted) throw error
    const reason = error.name === 'TimeoutError' ? `timeout after ${merged.decision.timeoutMs} ms` : (error.cause?.code ?? error.cause?.message ?? error.message)
    throw fail(`Cannot reach the decision service (${reason})`, 502)
  })
  return {
    ok: true,
    model: merged.decision.model,
    latencyMs: result.latencyMs,
    probability: result.answers.sanity?.noul ?? null,
  }
}

export function heuristicStatementHealth(model, statement) {
  const text = String(statement ?? '').trim()
  const isPureQuestion = /[?？]\s*$/u.test(text) && !/[。！；;]/u.test(text)
  const longEnough = text.replace(/\s+/gu, '').length >= 6 && !isPureQuestion
  const hasTrigger = longEnough && /如果|当|只要|满足|随着|因为|决定|导致|变化|依赖|根据|就会|说明|when|if|whenever|because|depends/iu.test(text)
  const hasBoundary = longEnough && /否则|不是|不|没|缺少|除非|只有|边界|反之|除外|不能|不会|otherwise|not|unless|only|without|except/iu.test(text)
  const checks = [
    { id: 'trigger', ok: hasTrigger },
    { id: 'boundary', ok: hasBoundary },
    { id: 'accurate', ok: longEnough },
    { id: 'ownWords', ok: longEnough },
  ]
  const score = !longEnough ? 1 : (hasTrigger ? 1.5 : 0.5) + (hasBoundary ? 1.5 : 0.5)
  const summaryKey = !longEnough
    ? 'statement_needs_trigger'
    : !hasTrigger
      ? 'statement_needs_trigger'
      : !hasBoundary
        ? 'statement_needs_boundary'
        : 'statement_ready'
  return { mode: 'heuristic', latencyMs: 0, score, checks, summaryKey }
}

export async function checkStatementHealth({ cwd, model, statement, signal, fetchImpl, allowLocalEndpoint = false }) {
  const text = String(statement ?? '').trim()
  const { apiKey } = await resolveStoredDecisionApiKey()
  if (!apiKey) return heuristicStatementHealth(model, text)
  let prefs
  try { prefs = await readPreferences(cwd, { allowLocalEndpoint }) } catch { return heuristicStatementHealth(model, text) }
  if (!prefs.decision.enabled || !prefs.decision.statementCheck) return heuristicStatementHealth(model, text)
  const desc = model.type === 'discriminative'
    ? `Discriminative concept: ${model.concept}`
    : `Associative rule: ${model.input} -> ${model.output}`
  const sharedInput = JSON.stringify({
    model: desc,
    referenceRule: model.reference,
    learnerStatement: text,
  })
  const questions = {
    has_trigger: { type: 'noul', instructions: 'Does learnerStatement clearly express the core condition or input trigger?' },
    has_boundary: { type: 'noul', instructions: 'Does learnerStatement specify the boundary, constraint, or when the rule does not apply?' },
    matches_rule: { type: 'noul', instructions: 'Is learnerStatement logically consistent with referenceRule without reversing or contradicting it?' },
    copied_verbatim: { type: 'noul', instructions: 'Does learnerStatement merely copy referenceRule wording verbatim rather than using the learner own words?' },
    completeness: {
      type: 'score',
      instructions: 'Rate how complete and accurate learnerStatement is as a learner-authored explanation of referenceRule.',
      criteria: [
        '0: Missing core rule or off-topic',
        '1: Vague fragment or example only',
        '2: Partial rule missing trigger condition or boundary',
        '3: Core rule mostly accurate with minor gap',
        '4: Complete, clear, accurate rule in own words',
      ],
    },
  }
  try {
    const result = await callDecisions({
      input: sharedInput,
      questions,
      config: { ...prefs.decision, apiKey, allowLocalEndpoint },
      signal,
      fetchImpl,
    })
    if (!result) return heuristicStatementHealth(model, text)
    const a = result.answers
    const triggerOk = (a.has_trigger?.noul ?? 0) >= 0.5
    const boundaryOk = (a.has_boundary?.noul ?? 0) >= 0.5
    const accurateOk = (a.matches_rule?.noul ?? 0) >= 0.5
    const ownWordsOk = (a.copied_verbatim?.noul ?? 0) < 0.65
    const checks = [
      { id: 'trigger', ok: triggerOk, confidence: a.has_trigger?.confidence },
      { id: 'boundary', ok: boundaryOk, confidence: a.has_boundary?.confidence },
      { id: 'accurate', ok: accurateOk, confidence: a.matches_rule?.confidence },
      { id: 'ownWords', ok: ownWordsOk, confidence: a.copied_verbatim?.confidence },
    ]
    const score = typeof a.completeness?.score === 'number' ? Number(a.completeness.score.toFixed(2)) : 0
    const summaryKey = !accurateOk
      ? 'statement_check_accuracy'
      : !ownWordsOk
        ? 'statement_too_close'
        : !triggerOk
          ? 'statement_needs_trigger'
          : !boundaryOk
            ? 'statement_needs_boundary'
            : 'statement_ready'
    return { mode: 'decision', latencyMs: result.latencyMs, score, checks, summaryKey }
  } catch {
    return { ...heuristicStatementHealth(model, text), fallback: true }
  }
}

export async function rerankMaterialBlocks({ cwd, query, hits, signal, fetchImpl, allowLocalEndpoint = false }) {
  if (!Array.isArray(hits) || hits.length <= 1) return hits
  const { apiKey } = await resolveStoredDecisionApiKey()
  if (!apiKey) return hits
  let prefs
  try { prefs = await readPreferences(cwd, { allowLocalEndpoint }) } catch { return hits }
  if (!prefs.decision.enabled || !prefs.decision.materialRerank) return hits

  const top = hits.slice(0, 20)
  const rest = hits.slice(20)
  const sharedInput = `Query: ${query}\n\n` + top.map((h, i) => `[${i}] ${h.block.title}\n${String(h.block.text ?? '').slice(0, 600)}`).join('\n\n')
  const criteria = [
    '0: Irrelevant to the query',
    '1: Mentions a keyword only superficially',
    '2: Partially relevant background',
    '3: Directly explains or defines the queried concept',
  ]
  const questions = Object.fromEntries(top.map((_h, i) => [`b_${i}`, {
    type: 'score',
    instructions: `Rate how directly candidate block [${i}] helps answer or explain the query.`,
    criteria,
  }]))
  try {
    const result = await callDecisions({
      input: sharedInput,
      questions,
      config: { ...prefs.decision, apiKey, allowLocalEndpoint },
      signal,
      fetchImpl,
    })
    if (!result) return hits
    const maxBm25 = Math.max(...top.map((h) => h.score), 1e-6)
    const scored = top.map((h, i) => {
      const dec = result.answers[`b_${i}`]?.score ?? 0
      const combined = 0.75 * (dec / 3) + 0.25 * (h.score / maxBm25)
      return { hit: h, combined, index: i }
    })
    scored.sort((a, b) => (b.combined - a.combined) || (a.index - b.index))
    return [...scored.map((s) => s.hit), ...rest]
  } catch {
    return hits
  }
}

export async function fastAssessWithDecision({ cwd, input, context, args, repeated, historyComplete, signal, fetchImpl, allowLocalEndpoint = false }) {
  const { apiKey } = await resolveStoredDecisionApiKey()
  if (!apiKey) return null
  let prefs
  try { prefs = await readPreferences(cwd, { allowLocalEndpoint }) } catch { return null }
  if (!prefs.decision.enabled || !prefs.decision.fastGrading) return null

  const isInfo = context.target?.kind === 'information'
  const expectedOutput = isInfo ? String(context.reference?.answer ?? '').trim() : String(args.expected?.output ?? '').trim()
  if (!expectedOutput) return null

  const gate = ['transfer', 'own-examples'].includes(args.questionType)
    ? Math.max(prefs.decision.threshold, 0.92)
    : prefs.decision.threshold

  const sharedInput = JSON.stringify({
    target: context.target,
    reference: context.reference,
    expectedOutput,
    visible: input.visible,
    learnerAnswer: input.answer,
    priorTeaching: input.priorTeaching.slice(-4),
    priorQuestions: input.priorQuestions.slice(-6),
  })

  const attributionCriteria = Object.fromEntries((context.attributions ?? []).map((key) => [
    key,
    `${ATTRIBUTION_LABEL[key] ?? key}: learner answer clearly exhibits ${key}`,
  ]))
  attributionCriteria.other = 'None of the listed cognitive attributions clearly apply'

  const questions = {
    card_complete: {
      type: 'noul',
      instructions: 'Is the visible question complete, self-contained, and unambiguous so the learner can answer fairly without hidden rules?',
    },
    verdict: {
      type: 'choice',
      instructions: 'Grade the learnerAnswer against reference, expectedOutput, and visible question.',
      criteria: {
        correct: 'Learner answer and reasoning correctly apply the rule or recall the exact fact',
        partial: 'Learner got part right or right conclusion with flawed/incomplete reasoning',
        wrong: 'Learner conclusion or core rule application is incorrect',
      },
    },
    explained_rule: {
      type: 'noul',
      instructions: 'Did the learner explain the underlying rule or reasoning behind their answer?',
    },
    attribution: {
      type: 'choice',
      instructions: 'If the answer is wrong or partial, select the primary cognitive attribution supported by learnerAnswer; otherwise pick other.',
      criteria: attributionCriteria,
    },
  }
  if (!isInfo) {
    questions.novel = {
      type: 'noul',
      instructions: 'Is the visible question a genuinely new situation rather than repeating or superficially renaming priorQuestions or priorTeaching examples?',
    }
  }

  let result
  try {
    result = await callDecisions({
      input: sharedInput,
      questions,
      config: { ...prefs.decision, apiKey, allowLocalEndpoint },
      signal,
      fetchImpl,
    })
  } catch {
    return null
  }
  if (!result) return null

  const a = result.answers
  const cardComplete = a.card_complete
  const verdictAns = a.verdict
  const explainedAns = a.explained_rule
  const novelAns = isInfo ? null : a.novel
  const attrAns = a.attribution

  if (!cardComplete || typeof cardComplete.noul !== 'number' || cardComplete.noul < gate) return null
  if (!verdictAns || !['correct', 'partial', 'wrong'].includes(verdictAns.choice) || (verdictAns.confidence ?? 0) < gate) return null
  if (!explainedAns || typeof explainedAns.noul !== 'number' || (explainedAns.confidence ?? 0) < gate) return null
  if (!isInfo && (!novelAns || typeof novelAns.noul !== 'number' || (novelAns.confidence ?? 0) < gate)) return null

  const verdict = verdictAns.choice
  const explainedRule = explainedAns.noul >= 0.5
  if (verdict !== 'correct' || !explainedRule) return null
  const isNovel = isInfo ? true : (novelAns.noul >= 0.5 && !repeated && historyComplete)
  const allowedAttrs = context.attributions ?? []
  const attribution = verdict !== 'correct' && attrAns && allowedAttrs.includes(attrAns.choice) && (attrAns.confidence ?? 0) >= gate
    ? attrAns.choice
    : undefined

  const minConfidence = Math.min(
    cardComplete.noul,
    verdictAns.confidence,
    explainedAns.confidence,
    ...(isInfo ? [] : [novelAns.confidence]),
  )

  const questionType = isInfo
    ? 'recall'
    : (QUESTION_TYPES.includes(args.questionType) && args.questionType !== 'recall' ? args.questionType : 'scenario')
  const difficulty = Number.isInteger(args.difficulty) ? Math.min(5, Math.max(1, args.difficulty)) : 2
  const feedback = verdict === 'correct'
    ? (explainedRule ? '决策模型高置信核验：结论与依据均符合规律。' : '决策模型高置信核验：结论正确，可再补充背后的规律说明。')
    : verdict === 'partial'
      ? '决策模型高置信核验：结论部分正确，推理依据还缺关键一步。'
      : '决策模型高置信核验：当前判断与目标规律不一致。'

  return {
    ...input,
    verdict,
    questionType,
    difficulty,
    novel: isNovel,
    explainedRule,
    feedback,
    expected: { output: expectedOutput },
    attribution,
    novelty: isNovel
      ? '决策模型核验为实质新情境'
      : historyComplete
        ? '未确认实质新情境，不计独立掌握'
        : '历史证据超出判题预算，无法确认新情境，不计独立掌握',
    evidence: {
      ...input.evidence,
      examinerDigest: createHash('sha256').update(result.rawText).digest('hex'),
      assessor: 'decision',
      model: prefs.decision.model,
      confidence: Number(minConfidence.toFixed(3)),
    },
  }
}

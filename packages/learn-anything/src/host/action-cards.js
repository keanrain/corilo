/** Next-step action cards (`learn_next`) and on-demand skill for the Learning Tutor. */
import { z as zod } from 'zod'

export const LEARN_NEXT_ACTION = 'learn_next'

const LEARN_NEXT_KINDS = ['continue', 'example', 'explain', 'pause']

const learnNextOptionSchema = zod.object({
  id: zod.string().trim().min(1).max(64),
  label: zod.string().trim().min(1).max(80),
  prompt: zod.string().trim().min(1).max(600),
  kind: zod.enum(LEARN_NEXT_KINDS).optional(),
})

export const learnNextDetailsSchema = zod.object({
  options: zod.array(learnNextOptionSchema)
    .min(2)
    .max(4)
    .refine(options => new Set(options.map(option => option.id)).size === options.length, {
      message: 'Option ids must be unique',
    }),
})

export const LEARN_NEXT_SKILL_INSTRUCTIONS = `# 下一步操作卡（\`learn_next\`）

讲完一个知识点、给出练习反馈或收束一小步时，如果 2–4 个简短的下一步选项能帮学习者保持节奏、省去“接下来该问什么”的负担，就使用本技能。

## 硬性规则

- **绝不**在包含 \`learn_question\` 的同一轮助手回复中输出 \`learn_next\` 操作卡，也**绝不**在 \`learn_question\` 仍在等待作答时输出。
- 每次最终回复最多只在末尾输出**一个** \`\`\`action-card\`\`\` 围栏代码块。
- 选项只写在卡片里：正文不要重复列举这些选项，发送的 \`prompt\` 中也不要包含工具名或内部 ID。
- 提供 **2 到 4 个**简短且互不重复的选项，\`kind\` 从 \`"continue"\`、\`"example"\`、\`"explain"\`、\`"pause"\` 中选择。
- 保持 \`id\`（1–64 字符、唯一）、\`label\`（1–80 字符、简洁按钮文字）和 \`prompt\`（1–600 字符、点击后作为学习者自然发言发送）清晰且可直接执行。
- **绝不**声称点击 \`learn_next\` 选项能证明掌握或写入 \`.learn/\` 进度记录；点击卡片只会记录所选方向并发送后续对话消息。

## 输出格式

\`\`\`action-card
{
  "action": "learn_next",
  "title": "下一步",
  "brief": "选一个方向继续",
  "details": {
    "options": [
      {
        "id": "continue",
        "label": "继续下一小步",
        "prompt": "继续下一小步吧。",
        "kind": "continue"
      },
      {
        "id": "example",
        "label": "再看一个例子",
        "prompt": "再给我看一个具体例子吧。",
        "kind": "example"
      },
      {
        "id": "explain",
        "label": "讲讲为什么",
        "prompt": "能用更直白的话讲讲这一步背后的道理吗？",
        "kind": "explain"
      },
      {
        "id": "pause",
        "label": "先停在这里",
        "prompt": "今天先学到这里吧，帮我保存一下进度。",
        "kind": "pause"
      }
    ]
  }
}
\`\`\`
`

export function isLiveTutorSession(ctx, session) {
  if (!session?.header?.cwd) return false
  if (session.header.origin === 'subagent') return false
  if (session.header.delegationDepth > 0) return false
  const preset = ctx?.get?.('agentPresets')?.presetForSession?.(session) ?? session.header.agentPreset
  if (preset !== 'learn-tutor') return false
  const archived = ctx?.get?.('workspaceRegistry')?.archivedSessionIds
  if (Array.isArray(archived) && session.id && archived.includes(session.id)) return false
  return true
}

export function registerLearnActionCardsHost(ctx) {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['actionCards'], scope => {
    if (typeof scope.actionCards?.register !== 'function') return
    scope.effect(() => scope.actionCards.register({
      action: LEARN_NEXT_ACTION,
      details: learnNextDetailsSchema,
      verbs: { choose: {} },
      openPhases: [],
      statusGuidance: 'The learner chose a next step on a learn_next card. Follow that step naturally.',
      statusFields: ['optionId', 'label', 'kind'],
      async act(agent, proposal, verb, payload) {
        if (!isLiveTutorSession(ctx, agent?.session)) {
          return { status: 'refused', reason: 'unavailable' }
        }
        if (verb !== 'choose') {
          return { status: 'refused', reason: 'unavailable' }
        }
        if (typeof scope.actionCards.view === 'function' && agent?.session && proposal?.cardId) {
          const view = scope.actionCards.view(agent.session)
          const existing = view?.decisions && Object.hasOwn(view.decisions, proposal.cardId)
            ? view.decisions[proposal.cardId]
            : undefined
          if (existing) {
            return { status: 'settled', decision: existing }
          }
        }
        const options = Array.isArray(proposal?.details?.options) ? proposal.details.options : []
        const optionId = typeof payload?.optionId === 'string' ? payload.optionId.trim() : ''
        const chosen = optionId ? options.find(option => option.id === optionId) : undefined
        if (!chosen) {
          return { status: 'refused', reason: 'invalid-option' }
        }
        const decision = {
          cardId: proposal.cardId,
          action: LEARN_NEXT_ACTION,
          phase: 'chosen',
          data: {
            optionId: chosen.id,
            label: chosen.label,
            ...(chosen.kind ? { kind: chosen.kind } : {}),
          },
        }
        scope.actionCards.record(agent, decision)
        return { status: 'settled', decision }
      },
    }), 'learn-anything.action-cards')
  })
}

export function registerLearnNextSkill(ctx) {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['skills', 'actionCards'], scope => {
    if (typeof scope.actionCards?.skillProvider !== 'function' || typeof scope.skills?.registerProvider !== 'function') {
      return
    }
    const candidate = {
      name: 'learn-next',
      description: 'Offer a compact next-step action card after teaching or wrapping up a step (never when learn_question is waiting for an answer).',
      provider: 'corilo-learn-next',
      source: 'bundled',
      rank: 100,
      locator: null,
      invocation: { modelInvocable: true, userInvocable: false },
    }
    scope.effect(() => scope.skills.registerProvider(scope.actionCards.skillProvider(candidate, async (_listed, options) => {
      options?.signal?.throwIfAborted?.()
      return {
        name: candidate.name,
        description: candidate.description,
        provider: candidate.provider,
        source: 'bundled',
        invocation: candidate.invocation,
        content: LEARN_NEXT_SKILL_INSTRUCTIONS,
      }
    })), 'learn-anything.learn-next-skill')
  })
}

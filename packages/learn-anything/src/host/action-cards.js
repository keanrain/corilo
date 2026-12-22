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

export const LEARN_NEXT_SKILL_INSTRUCTIONS = `# Learn Next Action Card (\`learn_next\`)

Use this skill after teaching a concept, giving exercise feedback, or wrapping up a learning step when 2–4 concise next-step choices help the learner keep momentum without having to think of what to ask next.

## Hard rules

- **NEVER** emit a \`learn_next\` action card in the same assistant turn as \`learn_question\` or while \`learn_question\` is waiting for an answer.
- Emit at most **one** \`\`\`action-card\`\`\` fenced block at the very end of your final response.
- List choices only in the card. Do not repeat the options in prose or include tool names or internal IDs in the message sent on click.
- Offer **2 to 4** short, distinct options with \`kind\` from \`"continue"\`, \`"example"\`, \`"explain"\`, or \`"pause"\`.
- Keep \`id\` (1–64 chars, unique), \`label\` (1–80 chars, concise button text), and \`prompt\` (1–600 chars, natural learner message sent when clicked) clear and directly actionable.
- **Never** claim that clicking a \`learn_next\` option proves mastery or writes to \`.learn/\` progress records; clicking a card only records the chosen direction and sends the follow-up prompt.

## Output format

\`\`\`action-card
{
  "action": "learn_next",
  "title": "Next step",
  "brief": "Choose how you would like to proceed from here.",
  "details": {
    "options": [
      {
        "id": "continue",
        "label": "Try the next step",
        "prompt": "Let's move on to the next step.",
        "kind": "continue"
      },
      {
        "id": "example",
        "label": "See another example",
        "prompt": "Show me another concrete example of this idea.",
        "kind": "example"
      },
      {
        "id": "explain",
        "label": "Explain why this works",
        "prompt": "Explain the underlying intuition behind this step in simpler terms.",
        "kind": "explain"
      },
      {
        "id": "pause",
        "label": "Save & pause here",
        "prompt": "Let's pause here for today.",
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

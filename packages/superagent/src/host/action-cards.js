export const SUPERAGENT_DECISION_ACTION = 'superagent_decision';

const MAX_OPTIONS = 8;
const MAX_CHOICE_LEN = 500;
const MAX_NOTE_LEN = 2000;

export const decisionDetailsSchema = {
  safeParse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { success: false, error: new Error('details must be an object') };
    }
    const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
    if (!taskId) {
      return { success: false, error: new Error('details.taskId must be a non-empty string') };
    }
    if (raw.prompt !== undefined && typeof raw.prompt !== 'string') {
      return { success: false, error: new Error('details.prompt must be a string when provided') };
    }
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';

    if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > MAX_OPTIONS) {
      return { success: false, error: new Error(`details.options must be an array of 1..${MAX_OPTIONS} non-empty strings`) };
    }
    const options = [];
    for (const item of raw.options) {
      if (typeof item !== 'string' || !item.trim()) {
        return { success: false, error: new Error('details.options entries must be non-empty strings') };
      }
      options.push(item.trim());
    }

    if (raw.allowCustom !== undefined && typeof raw.allowCustom !== 'boolean') {
      return { success: false, error: new Error('details.allowCustom must be a boolean when provided') };
    }
    const allowCustom = raw.allowCustom !== false;

    return {
      success: true,
      data: {
        taskId,
        ...(prompt ? { prompt } : {}),
        options,
        allowCustom,
      },
    };
  },
};

export function createSuperagentDecisionKind(actionCards, runtime) {
  return {
    action: SUPERAGENT_DECISION_ACTION,
    details: decisionDetailsSchema,
    verbs: {
      decide: { writes: true },
    },
    openPhases: ['failed'],
    statusFields: ['taskId', 'choice', 'note', 'taskStatus'],
    statusGuidance: 'The user decided a waiting SuperAgent worker task directly via the inline action card; the choice and optional note have already been forwarded to the worker.',
    async act(agent, proposal, verb, payload) {
      if (verb !== 'decide') {
        return { status: 'refused', reason: 'unsupported_verb' };
      }
      const masterId = runtime.store?.getMasterSessionId?.() ?? null;
      if (!agent?.id || !masterId || agent.id !== masterId) {
        return { status: 'refused', reason: 'unauthorized' };
      }

      const existing = typeof actionCards?.view === 'function' && agent?.session
        ? actionCards.view(agent.session)?.decisions?.[proposal?.cardId]
        : null;
      if (existing && existing.phase && existing.phase !== 'failed') {
        return { status: 'settled', decision: existing };
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { status: 'refused', reason: 'invalid_payload' };
      }
      const choice = typeof payload.choice === 'string' ? payload.choice.trim() : '';
      if (!choice || choice.length > MAX_CHOICE_LEN) {
        return { status: 'refused', reason: 'invalid_choice' };
      }
      const options = Array.isArray(proposal?.details?.options) ? proposal.details.options : [];
      if (proposal?.details?.allowCustom === false && !options.includes(choice)) {
        return { status: 'refused', reason: 'invalid_choice' };
      }
      if (payload.note !== undefined && typeof payload.note !== 'string') {
        return { status: 'refused', reason: 'invalid_note' };
      }
      const note = typeof payload.note === 'string' ? payload.note.trim() : '';
      if (note.length > MAX_NOTE_LEN) {
        return { status: 'refused', reason: 'invalid_note' };
      }

      const taskId = proposal.details.taskId;
      const task = runtime.getTask(taskId);
      if (!task) {
        return { status: 'refused', reason: 'not_found' };
      }
      if (task.status !== 'waiting_human') {
        return { status: 'refused', reason: 'not_waiting' };
      }

      try {
        const updated = await runtime.decideTask(taskId, { choice, note });
        const decision = {
          cardId: proposal.cardId,
          action: SUPERAGENT_DECISION_ACTION,
          phase: 'decided',
          data: {
            taskId,
            choice,
            ...(note ? { note } : {}),
            taskStatus: updated.status,
          },
        };
        actionCards.record(agent, decision);
        return { status: 'settled', decision };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const failedDecision = {
          cardId: proposal.cardId,
          action: SUPERAGENT_DECISION_ACTION,
          phase: 'failed',
          data: {
            taskId,
            choice,
            ...(note ? { note } : {}),
            error: message,
          },
        };
        try {
          actionCards.record(agent, failedDecision);
        } catch {}
        return { status: 'settled', decision: failedDecision };
      }
    },
  };
}

export function registerSuperagentActionCards(ctx, runtime) {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['actionCards'], (scope) => {
    if (!scope?.actionCards || typeof scope.actionCards.register !== 'function') return;
    const kind = createSuperagentDecisionKind(scope.actionCards, runtime);
    scope.effect(() => scope.actionCards.register(kind));
  });
}

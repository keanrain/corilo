import { createHash } from 'node:crypto';
import { taskValue } from './task-service.mjs';

export const ACTION_PROPOSE_TODOS = 'corilo_propose_todos';
export const TODO_ACTION_CARD_SKILL_NAME = 'corilo-propose-todos';
export const TODO_ACTION_CARD_SKILL_PROVIDER = 'corilo-todos-action-cards';

const BUNDLED_SKILL_RANK = 600;
const MAX_ITEMS = 20;
const MAX_TITLE_CODE_POINTS = 200;
const MAX_BODY_CODE_POINTS = 4000;
const MAX_REQUEST_ID_CODE_POINTS = 128;

const ALLOWED_ITEM_KEYS = new Set([
  'title',
  'body',
  'priority',
  'startAt',
  'endAt',
  'allDay',
  'reminderAt',
]);
const ALLOWED_PRIORITIES = new Set(['normal', 'high', 'urgent']);
const OPTIONAL_DATE_FIELDS = ['startAt', 'endAt', 'reminderAt'];

export const TODO_ACTION_CARD_SKILL_CONTENT = `# Propose Personal Tasks (Corilo Todos Action Card)

Use this skill when you want to suggest one or more personal tasks or reminders for the user to review and explicitly confirm before adding them to Corilo Todos.

## When to propose a card

- You extracted action items from a conversation, brainstorm, plan, or meeting notes and want the user to pick which ones to add to their personal Todos.
- The user asks you to draft, break down, or suggest follow-up tasks without having explicitly asked you to save them immediately via tool calls.
- Nothing is written to Todos until the user clicks **Add to Todos** on the card.

## Strict Planner v3 rules

- Never auto-sync Markdown checklists (\`- [ ]\`) from notes into Todos. Markdown checklists remain plain source text unless the user explicitly asks to propose tasks for confirmation.
- Only include supported item fields: \`title\`, \`body\`, \`priority\`, \`startAt\`, \`endAt\`, \`allDay\`, \`reminderAt\`.
- NEVER include \`notePath\`, \`recurrence\`, \`status\`, \`listId\`, or any other unknown field — cards with unsupported fields will be rejected.
- Include between 1 and 20 items per card.
- Do not recreate tasks that were already created or skipped by the user in prior action-card status receipts.
- Date/time formats:
  - All-day date: set \`allDay: true\` (or omit \`allDay\`) and use \`YYYY-MM-DD\` for \`startAt\` (and optional exclusive \`endAt\`).
  - Timed schedule: set \`allDay: false\` and use an ISO-8601 instant with UTC \`Z\` or explicit offset (e.g. \`2026-05-01T09:00:00+08:00\`) for \`startAt\` (and optional \`endAt\`).
  - Reminder: \`reminderAt\` must be an ISO-8601 instant with UTC \`Z\` or explicit offset, or \`null\`.

## How to emit the card

At the end of your final answer, emit at most one fenced block with language \`action-card\` containing a single JSON object. The raw block is hidden in the UI and rendered as an interactive checklist card below your answer.

\`\`\`action-card
{
  "action": "corilo_propose_todos",
  "title": "Suggested tasks from our discussion",
  "brief": "Select the tasks you want to add to Corilo Todos.",
  "details": {
    "items": [
      {
        "title": "Draft weekly summary",
        "body": "Cover milestones and open blockers",
        "priority": "high",
        "startAt": "2026-05-01",
        "allDay": true
      }
    ]
  }
}
\`\`\`
`;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isCleanString(value) {
  return typeof value === 'string' && value.isWellFormed() && !value.includes('\0');
}

export function validateProposeTodosDetails(raw) {
  if (!isPlainObject(raw)) {
    return { success: false, error: 'details must be a plain object' };
  }
  const topKeys = Object.keys(raw);
  if (topKeys.some((key) => key !== 'items')) {
    return { success: false, error: 'details contains unsupported fields' };
  }
  if (!Array.isArray(raw.items) || raw.items.length < 1 || raw.items.length > MAX_ITEMS) {
    return { success: false, error: `items must be an array of 1..${MAX_ITEMS} entries` };
  }

  const normalizedItems = [];
  for (let i = 0; i < raw.items.length; i++) {
    const item = raw.items[i];
    if (!isPlainObject(item)) {
      return { success: false, error: `items[${i}] must be a plain object` };
    }
    const keys = Object.keys(item);
    for (const key of keys) {
      if (!ALLOWED_ITEM_KEYS.has(key)) {
        return { success: false, error: `items[${i}] contains unsupported field "${key}"` };
      }
    }

    if (!isCleanString(item.title)) {
      return { success: false, error: `items[${i}].title must be a non-empty string` };
    }
    const title = item.title.trim();
    const titleLen = [...title].length;
    if (titleLen < 1 || titleLen > MAX_TITLE_CODE_POINTS) {
      return { success: false, error: `items[${i}].title must be 1..${MAX_TITLE_CODE_POINTS} characters` };
    }

    const clean = { title };

    if (item.body !== undefined) {
      if (!isCleanString(item.body) || [...item.body].length > MAX_BODY_CODE_POINTS) {
        return { success: false, error: `items[${i}].body must be a string <= ${MAX_BODY_CODE_POINTS} characters` };
      }
      clean.body = item.body;
    }

    if (item.priority !== undefined) {
      if (typeof item.priority !== 'string' || !ALLOWED_PRIORITIES.has(item.priority)) {
        return { success: false, error: `items[${i}].priority must be normal, high, or urgent` };
      }
      clean.priority = item.priority;
    }

    if (item.allDay !== undefined) {
      if (typeof item.allDay !== 'boolean') {
        return { success: false, error: `items[${i}].allDay must be a boolean` };
      }
      clean.allDay = item.allDay;
    }

    for (const field of OPTIONAL_DATE_FIELDS) {
      if (item[field] !== undefined) {
        if (item[field] !== null && !isCleanString(item[field])) {
          return { success: false, error: `items[${i}].${field} must be a string or null` };
        }
        clean[field] = item[field];
      }
    }

    try {
      taskValue(clean);
    } catch (error) {
      return {
        success: false,
        error: `items[${i}]: ${error?.message || 'invalid task value'}`,
      };
    }

    normalizedItems.push(clean);
  }

  return { success: true, data: { items: normalizedItems } };
}

export const proposeTodosDetailsSchema = {
  safeParse(raw) {
    return validateProposeTodosDetails(raw);
  },
};

export function validateProposeTodosIndices(payload, itemCount) {
  if (
    payload === undefined ||
    payload === null ||
    !Object.hasOwn(payload, 'indices') ||
    payload.indices === undefined
  ) {
    return {
      ok: true,
      indices: Array.from({ length: itemCount }, (_, i) => i),
    };
  }
  if (!Array.isArray(payload.indices)) {
    return { ok: false, reason: 'invalid_indices' };
  }
  if (payload.indices.length === 0) {
    return { ok: false, reason: 'no_items_selected' };
  }
  const seen = new Set();
  const indices = [];
  for (const idx of payload.indices) {
    if (
      typeof idx !== 'number' ||
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx >= itemCount ||
      seen.has(idx)
    ) {
      return { ok: false, reason: 'invalid_indices' };
    }
    seen.add(idx);
    indices.push(idx);
  }
  return { ok: true, indices };
}

export function buildActionCardRequestId(cardId, idx) {
  const direct = `ac:${cardId}:${idx}`;
  if (
    direct.isWellFormed() &&
    [...direct].length <= MAX_REQUEST_ID_CODE_POINTS &&
    !/[\u0000-\u001f\u007f]/.test(direct)
  ) {
    return direct;
  }
  const digest = createHash('sha256').update(String(cardId)).digest('hex').slice(0, 32);
  return `ac:${digest}:${idx}`;
}

export function registerTodoActionCards(ctx, store) {
  ctx.inject(['actionCards'], (scope) => {
    scope.effect(() =>
      scope.actionCards.register({
        action: ACTION_PROPOSE_TODOS,
        details: proposeTodosDetailsSchema,
        verbs: { create: { writes: true } },
        openPhases: ['failed'],
        statusFields: ['createdCount', 'skippedCount', 'failedCount', 'titles'],
        statusGuidance: 'Do not recreate tasks that were already created or skipped by the user.',
        async act(agent, proposal, verb, payload) {
          if (verb !== 'create') {
            return { status: 'refused', reason: 'unavailable' };
          }
          if (typeof scope.actionCards.view === 'function' && agent?.session) {
            const view = scope.actionCards.view(agent.session);
            const existing =
              view?.decisions && Object.hasOwn(view.decisions, proposal.cardId)
                ? view.decisions[proposal.cardId]
                : undefined;
            if (existing && existing.phase !== 'failed') {
              return { status: 'settled', decision: existing };
            }
          }

          const items = proposal.details.items;
          const selection = validateProposeTodosIndices(payload, items.length);
          if (!selection.ok) {
            return { status: 'refused', reason: selection.reason };
          }

          const createdIds = [];
          const createdTitles = [];
          const errors = [];

          for (const idx of selection.indices) {
            const item = items[idx];
            try {
              const task = await store.createTask(item, {
                requestId: buildActionCardRequestId(proposal.cardId, idx),
              });
              createdIds.push(task.id);
              createdTitles.push(task.title);
            } catch (error) {
              errors.push(error?.message || 'Failed to create task');
            }
          }

          const skippedCount = items.length - selection.indices.length;
          const failedCount = errors.length;

          if (createdIds.length === 0) {
            const decision = {
              cardId: proposal.cardId,
              action: ACTION_PROPOSE_TODOS,
              phase: 'failed',
              data: {
                error: errors[0] || 'Failed to create tasks',
                failedCount,
                skippedCount,
                ...(errors.length ? { errors } : {}),
              },
            };
            scope.actionCards.record(agent, decision);
            return { status: 'settled', decision };
          }

          const decision = {
            cardId: proposal.cardId,
            action: ACTION_PROPOSE_TODOS,
            phase: 'created',
            data: {
              createdCount: createdIds.length,
              skippedCount,
              failedCount,
              titles: createdTitles,
              ids: createdIds,
              ...(errors.length ? { errors } : {}),
            },
          };
          scope.actionCards.record(agent, decision);
          return { status: 'settled', decision };
        },
      }),
    );
  });

  ctx.inject(['skills', 'actionCards'], (scope) => {
    const candidate = {
      name: TODO_ACTION_CARD_SKILL_NAME,
      description:
        'Propose personal tasks in an interactive confirmation card (action-card block with action "corilo_propose_todos") so the user can review, select, and explicitly add them to Corilo Todos. Use when suggesting follow-up tasks from discussions or plans; never auto-sync Markdown checklists or invent notePath.',
      provider: TODO_ACTION_CARD_SKILL_PROVIDER,
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      locator: null,
      invocation: { modelInvocable: true, userInvocable: false },
    };
    const { rank: _rank, locator: _locator, ...summary } = candidate;
    const provider = scope.actionCards.skillProvider(candidate, async (_listed, options) => {
      options?.signal?.throwIfAborted();
      return {
        ...summary,
        content: TODO_ACTION_CARD_SKILL_CONTENT,
      };
    });
    scope.effect(() => scope.skills.registerProvider(provider));
  });
}

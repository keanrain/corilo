import { defineTool } from '@deepseek-ai/dsh-tools';

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

const check = (signal) => signal?.throwIfAborted();

export function createMasterTools(runtime) {
  return [
    defineTool({
      name: 'superagent_dispatch',
      description: 'Create and queue an isolated background Worker or read-only Researcher Session to execute a task asynchronously. Returns immediately with the task id; worker reports arrive automatically as [Superagent Report] messages.',
      parameters: {
        title: { type: 'string', required: true, description: 'Concise task title (<= 160 chars).' },
        brief: { type: 'string', required: true, description: 'Clear goal, context, desired format, and constraints for the worker.' },
        role: { type: 'string', enum: ['worker', 'researcher'], description: 'Execution role: worker (full file/shell access for organizing notes, documents, scripts) or researcher (read-only knowledge & web research). Defaults to worker.' },
        cwd: { type: 'string', description: 'Omit for a new Worker task folder or for a Researcher reading the current workspace. Supply an existing absolute project directory or configured alias only for an explicit target.' },
        provider: { type: 'string', description: 'Optional model provider id (must be paired with model).' },
        model: { type: 'string', description: 'Optional model id (must be paired with provider).' },
        dedupe_key: { type: 'string', description: 'Optional idempotency key; if an active task already shares this key, returns it instead of spawning a duplicate.' },
        expect_restart: { type: 'boolean', description: 'Optional flag for planned host-restart tasks (e.g. dsh-restart). When the host comes back online, the interrupted task resolves as done with a relay report instead of sticking in failed.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.dispatchTask({
          title: args.title,
          brief: args.brief,
          role: args.role || 'worker',
          cwd: args.cwd,
          provider: args.provider,
          model: args.model,
          dedupeKey: args.dedupe_key,
          expectRestart: args.expect_restart === true,
        }, exec?.agent);
      },
    }),
    defineTool({
      name: 'superagent_list',
      description: 'List Superagent tasks, summary counts, queue state, token usage, pause state, and DSH scheduled tasks.',
      parameters: {
        status: {
          type: 'string',
          enum: ['all', 'attention', 'active', 'finished', 'queued', 'running', 'waiting_human', 'done', 'failed', 'cancelled'],
          description: 'Filter by task status group or exact status. Defaults to all.',
        },
        limit: { type: 'integer', description: 'Max tasks to return (1-200, default 50).' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.getOverview(args);
      },
    }),
    defineTool({
      name: 'superagent_read',
      description: 'Read a task\'s full brief, current status, role, token usage, artifacts, worker session id, and complete report timeline.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Task id, e.g. sa-1234abcd.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.getTaskWithReports(args.task_id);
      },
    }),
    defineTool({
      name: 'superagent_message',
      description: 'Send follow-up instructions or a user decision to an existing task\'s Worker Session, waking it if needed.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Task id.' },
        message: { type: 'string', required: true, description: 'Follow-up instruction or human decision to deliver to the worker.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.messageWorker(args.task_id, args.message);
      },
    }),
    defineTool({
      name: 'superagent_retry',
      description: 'Retry a failed, waiting_human, cancelled, or completed task with optional instructions. An archived parent requires a fresh Worker Session.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Task id.' },
        note: { type: 'string', description: 'Optional note telling the worker what changed or how to proceed.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.retryTask(args.task_id, args.note || '', exec?.agent);
      },
    }),
    defineTool({
      name: 'superagent_cancel',
      description: 'Cancel a queued, running, or waiting_human task and attempt to stop its active worker turn.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Task id.' },
        reason: { type: 'string', description: 'Optional cancellation reason.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.cancelTask(args.task_id, args.reason || '');
      },
    }),
    defineTool({
      name: 'superagent_dismiss',
      description: 'Dismiss a verified terminal failed task (such as a confirmed planned-restart interruption) so it is cleared from the Decision Inbox with an audit reason. Refuses non-failed tasks.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Failed task id.' },
        reason: { type: 'string', required: true, description: 'Short verification note explaining why this failed task is safe to dismiss.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.dismissTask(args.task_id, args.reason);
      },
    }),
    defineTool({
      name: 'superagent_pause',
      description: 'Pause or resume automatic worker dispatching and delivery.',
      parameters: {
        paused: { type: 'boolean', required: true, description: 'true to pause, false to resume.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.setPaused(args.paused);
      },
    }),
    defineTool({
      name: 'superagent_memory_read',
      description: 'Read the user\'s persistent Markdown personal memory file (preferences, repository conventions, long-term notes).',
      parameters: {},
      output,
      async execute(_args, exec) {
        check(exec?.signal);
        return runtime.readMemory();
      },
    }),
    defineTool({
      name: 'superagent_memory_update',
      description: 'Update the user\'s persistent Markdown personal memory file: append a bullet, correct/supersede an outdated bullet into ## Archived, archive an inactive bullet into ## Archived, or replace the entire file.',
      parameters: {
        mode: { type: 'string', enum: ['append', 'replace', 'correct', 'archive'], description: 'append (default), correct (supersede matching active bullet into ## Archived and insert updated bullet), archive (move matching active bullet into ## Archived), or replace (overwrite entire memory file).' },
        section: { type: 'string', description: 'Target ## Markdown section heading when mode is append or correct. Defaults to Notes (or the original section for correct).' },
        match: { type: 'string', description: 'Required for mode="correct" or mode="archive": unique substring identifying the active bullet to supersede or archive.' },
        content: { type: 'string', description: 'Bullet text (for append/correct) or full Markdown text (for replace). Optional when mode="archive".' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        const mode = args.mode || 'append';
        const sessionId = typeof exec?.agent?.id === 'string' ? exec.agent.id : '';
        if (mode === 'replace') {
          if (typeof args.content !== 'string') throw new Error('mode="replace" requires string content');
          return runtime.writeMemory(args.content);
        }
        if (mode === 'correct') {
          return runtime.correctMemory({
            match: args.match,
            entry: args.content,
            section: args.section,
            sessionId,
          });
        }
        if (mode === 'archive') {
          return runtime.archiveMemory({ match: args.match });
        }
        return runtime.appendMemory({ section: args.section || 'Notes', entry: args.content, sessionId });
      },
    }),
    defineTool({
      name: 'superagent_goals',
      description: 'List, add, update, complete, or delete ongoing personal focus goals (books being read, multi-week research threads, recurring schedule initiatives). Keep durable habits/rules in superagent_memory_update and stage-bound ongoing goals here.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['list', 'add', 'update', 'complete', 'delete'],
          description: 'Goal operation to perform.',
        },
        id: { type: 'string', description: 'Goal id (e.g. goal-1234abcd), required for update, complete, or delete.' },
        title: { type: 'string', description: 'Goal title (<= 160 chars), required for add and optional for update.' },
        note: { type: 'string', description: 'Optional progress note, current chapter/milestone, or preference (<= 1000 chars).' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        if (args.action === 'list') {
          return { goals: runtime.listGoals({ includeCompleted: true }) };
        }
        if (args.action === 'add') {
          return runtime.saveGoal({ title: args.title, note: args.note || '', status: 'active' });
        }
        if (args.action === 'update') {
          const id = typeof args.id === 'string' ? args.id.trim() : '';
          if (!id) throw new Error('update requires goal id');
          return runtime.saveGoal({
            id,
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.note !== undefined ? { note: args.note } : {}),
          });
        }
        if (args.action === 'complete') {
          const id = typeof args.id === 'string' ? args.id.trim() : '';
          if (!id) throw new Error('complete requires goal id');
          return runtime.saveGoal({
            id,
            ...(args.note !== undefined ? { note: args.note } : {}),
            status: 'done',
          });
        }
        if (args.action === 'delete') {
          const id = typeof args.id === 'string' ? args.id.trim() : '';
          if (!id) throw new Error('delete requires goal id');
          return runtime.deleteGoal(id);
        }
        throw new Error(`Unknown goal action: ${args.action}`);
      },
    }),
  ];
}

export function createHeartbeatTools(runtime) {
  return [
    defineTool({
      name: 'superagent_heartbeat_check',
      description: 'Check the heartbeat mute valve before composing a scheduled briefing (daily-briefing, weekly-review, etc.). Returns action="mute" when the valve is enabled and there are no due items, attention items, or substantive changes since the last snapshot. Pass force=true for explicit user requests.',
      parameters: {
        schedule_key: { type: 'string', description: 'Stable schedule key (e.g. "daily-briefing", "weekly-review"). Defaults to "default".' },
        due_todos: { type: 'integer', description: 'Optional count of personal todos due today.' },
        overdue_todos: { type: 'integer', description: 'Optional count of overdue personal todos.' },
        due_reviews: { type: 'integer', description: 'Optional count of learning topics due for review.' },
        force: { type: 'boolean', description: 'Set true when the user explicitly asked for a briefing right now (bypasses mute).' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.checkHeartbeat({
          scheduleKey: args.schedule_key,
          dueTodos: args.due_todos ?? 0,
          overdueTodos: args.overdue_todos ?? 0,
          dueReviews: args.due_reviews ?? 0,
          force: args.force === true,
          signal: exec?.signal,
        });
      },
    }),
  ];
}

export function createWorkerTools(runtime, taskId) {
  return [
    defineTool({
      name: 'superagent_report',
      description: 'Report progress, completion (ready), a question requiring human decision (blocked), or unrecoverable failure (failed) back to the Superagent Main Session.',
      parameters: {
        status: {
          type: 'string',
          required: true,
          enum: ['progress', 'ready', 'blocked', 'failed', 'dropped'],
          description: 'Report status.',
        },
        summary: {
          type: 'string',
          required: true,
          description: 'Concise summary of progress, final results, verification, or failure cause.',
        },
        human_action: {
          type: 'string',
          description: 'Required when status is blocked: the exact question or decision needed from the user.',
        },
        options: {
          type: 'array',
          description: 'Optional 2-5 concise clickable choices when status is blocked so the user can decide with one click.',
          items: { type: 'string' },
        },
        artifacts: {
          type: 'array',
          description: 'Optional list of concrete deliverables (files, branches, URLs, test reports).',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              label: { type: 'string', description: 'Short display name (required).' },
              path: { type: 'string', description: 'Absolute file path, branch name, or URL (required).' },
              kind: { type: 'string', description: 'Optional category: file, branch, url, report.' },
            },
          },
        },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.handleWorkerReport(taskId, {
          kind: args.status,
          summary: args.summary,
          humanAction: args.human_action || '',
          options: args.options || [],
          artifacts: args.artifacts || [],
        });
      },
    }),
  ];
}

export function createLearningTools(runtime) {
  const topic = { type: 'string', required: true, description: 'Registered topicId from learning_topics_list.' };
  const requestId = { type: 'string', required: true, description: 'Stable unique ID for this user request (ASCII, e.g. UUID). Keep it on retry.' };
  const tool = (name, description, parameters, run, { card, requireUser = () => false } = {}) => defineTool({
    name, description, parameters,
    output: card ? { ...output, presentationMeta: (_args, value) => ({ coriloLearning: { card, value } }) } : output,
    async execute(args, exec) {
      check(exec.signal);
      const topics = await runtime.authorizeLearning(exec.agent, exec.signal, requireUser(args));
      return run(topics, args, exec);
    },
  });
  return [
    tool('learning_topics_list', 'List the owner’s registered learning topics by ID and name.', {},
      (topics) => ({ topics: topics.list() })),
    tool('learning_topic_create', 'Create a managed learning topic only when the learner explicitly asks to create one. If a name already exists, returns that topic.', {
      name: { type: 'string', required: true, description: 'Learner-approved display name.' },
      request_id: requestId,
    }, (topics, args) => topics.create(args.name, args.request_id), { requireUser: () => true }),
    tool('learning_topic_rename', 'Change the display name of a registered topic when the learner explicitly asks. Keeps its ID and workspace.', {
      topic_id: topic,
      name: { type: 'string', required: true, description: 'New display name.' },
    }, (topics, args) => topics.rename(args.topic_id, args.name), { requireUser: () => true }),
    tool('learning_open', 'Prepare an Enter Learning card. Resume by default in conversation. Choose fresh only when the learner explicitly asks for a new tutor chat. Reuse the same request_id when retrying a request; choose a new one for a separate request.', {
      topic_id: topic,
      mode: { type: 'string', required: true, enum: ['resume', 'fresh'] },
      request_id: requestId,
    }, (topics, args, exec) => topics.open({
      topicId: args.topic_id, mode: args.mode, requestId: args.request_id, signal: exec.signal,
    }), { card: 'open', requireUser: (args) => args.mode === 'fresh' }),
    tool('learning_summary', 'Read saved progress and due review count for one registered topic. Use for “where did I leave off?” and morning briefings.', {
      topic_id: topic,
    }, (topics, args) => topics.summary(args.topic_id), { card: 'summary' }),
    tool('learning_reminder_migrate', 'Move an existing native daily review reminder to this Main Session only on the learner’s explicit request. A deleted or missing reminder is never recreated. If a delivery is due or still executing, report that the move was deferred.', {
      topic_id: topic,
    }, (topics, args, exec) => topics.migrateReminder(args.topic_id, exec.agent.id, exec.signal), { requireUser: () => true }),
  ];
}

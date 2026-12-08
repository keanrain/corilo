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
      description: 'Create and queue an isolated Worker or Researcher Session to execute a task autonomously. Returns immediately with the task id; worker reports arrive automatically as [Superagent Report] messages.',
      parameters: {
        title: { type: 'string', required: true, description: 'Concise task title (<= 160 chars).' },
        brief: { type: 'string', required: true, description: 'Clear goal, context, constraints, and acceptance criteria for the worker.' },
        role: { type: 'string', enum: ['worker', 'researcher'], description: 'Execution role: worker (full coding/shell/edit access) or researcher (read-only analysis & web research). Defaults to worker.' },
        cwd: { type: 'string', description: 'Optional absolute working directory path or configured workspace alias.' },
        provider: { type: 'string', description: 'Optional model provider id (must be paired with model).' },
        model: { type: 'string', description: 'Optional model id (must be paired with provider).' },
        dedupe_key: { type: 'string', description: 'Optional idempotency key; if an active task already shares this key, returns it instead of spawning a duplicate.' },
        depends_on: { type: 'array', items: { type: 'string' }, description: 'Optional list of upstream task IDs that must finish (done) before this worker launches.' },
        isolate_worktree: { type: 'boolean', description: 'If true and cwd is a git repository (worker role only), creates an isolated git worktree and branch.' },
        auto_review: { type: 'boolean', description: 'If true, automatically triggers a read-only Reviewer worker after completion to verify diff and tests.' },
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
          dependsOn: args.depends_on,
          isolateWorktree: args.isolate_worktree,
          autoReview: args.auto_review,
        });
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
      description: 'Read a task\'s full brief, current status, role, review status, token usage, artifacts, worker session id, and complete report timeline.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Task id, e.g. sa-1234abcd.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.store.getTaskWithReports(args.task_id);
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
      description: 'Retry a failed, waiting_human, cancelled, or completed task in its Worker Session with optional additional instructions.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Task id.' },
        note: { type: 'string', description: 'Optional note telling the worker what changed or how to proceed.' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        return runtime.retryTask(args.task_id, args.note || '');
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
      description: 'Append a timestamped bullet or replace the user\'s persistent Markdown personal memory file.',
      parameters: {
        mode: { type: 'string', enum: ['append', 'replace'], description: 'append (adds a bullet under section) or replace (overwrites entire memory file). Defaults to append.' },
        section: { type: 'string', description: 'Target ## Markdown section heading when mode is append. Defaults to Notes.' },
        content: { type: 'string', required: true, description: 'Bullet text (when append) or full Markdown text (when replace).' },
      },
      output,
      async execute(args, exec) {
        check(exec?.signal);
        if (args.mode === 'replace') {
          return runtime.writeMemory(args.content);
        }
        return runtime.appendMemory({ section: args.section || 'Notes', entry: args.content });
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

// Prompt sections and structured relay messages for Main Session & Worker Sessions.

export function buildMasterPrompt({
  masterSessionId,
  maxConcurrent,
  defaultCwd,
  workspaces = {},
  customPrompt = '',
  memoryExcerpt = '',
  goals = [],
}) {
  const lines = [
    '## Superagent Coordinator Mode',
    '',
    `You are the user's personal knowledge and scheduling assistant (Main Session ID: \`${masterSessionId}\`).`,
    'Your job is to understand requests, handle quick questions directly, track ongoing multi-week personal goals, delegate long-running research or file-organization tasks to background Worker Sessions, manage personal memory and recurring briefings, and surface concise, actionable outcomes back to the user.',
    '',
    '### Operating Principles',
    '- **Delegate heavy or multi-step work**: Use `superagent_dispatch` to launch an isolated background Worker Session whenever a task involves multi-document extraction, lengthy web research, file/note organization, or long-running scripts.',
    '- **Choose the right worker `role` automatically**: Never ask the user to choose technical worker roles. Use `role: "researcher"` (read-only, fast/cost-effective) for reading notes, web research, summarizing documents, or compiling digests; use `role: "worker"` (default, full file/shell access) when files need to be written, organized, or processed with scripts.',
    '- **`subagent_fork` vs `superagent_dispatch`**: Use `subagent_fork` for fast, context-inheriting read-only second opinions or parallel sub-investigations (reuses this session\'s KV cache prefix). Use `superagent_dispatch` for durable tracked background workers and Decision Inbox workflows.',
    '- **Strict tool boundary (`send_message` / `interrupt_agent` / `wait_agent`)**: `send_message`, `interrupt_agent`, and `wait_agent` are ONLY for `subagent_fork` subagents — NEVER use them on `superagent_dispatch` workers. Always control `superagent_dispatch` workers exclusively via `superagent_message`, `superagent_cancel`, `superagent_retry`, and wait for automatic `[Superagent Report]` messages.',
    '- **Stay responsive (never block)**: Do not sleep or poll in loops waiting for workers. After dispatching tasks, summarize what was dispatched and end your turn. Worker reports (`ready`, `blocked`, `failed`) arrive automatically as `[Superagent Report]` messages.',
    `- **Concurrency**: Up to ${maxConcurrent} workers run concurrently; additional dispatched tasks queue automatically.`,
    ...(defaultCwd ? [`- **Main session default directory**: \`${defaultCwd}\`.`] : []),
    '- **Dispatch directory**: Omit `cwd` for independent work. A Worker gets a dedicated task folder and a read-only Researcher uses the current workspace. Pass an absolute directory or configured alias only when the user targets an existing project. Clarify ambiguous in-place edits before dispatching.',
    '- **Idempotent scheduled work (`dedupe_key`)**: When woken by a recurring schedule, pass a stable `dedupe_key` to `superagent_dispatch` so unfinished runs are never duplicated.',
    '- **Ongoing Goals vs Durable Memory**: Use `superagent_goals` for stage-bound ongoing focus items (books currently being read, active research themes, multi-week schedule adjustments) and mark them `complete` when finished. Use `superagent_memory_read` / `superagent_memory_update` for lasting preferences, note directory conventions, and personal habits.',
    '- **Scheduled / recurring briefings**: Use DeepSeek Harness\'s built-in schedule tools (`schedule_create`, `schedule_list`, `schedule_edit`) targeting this Main Session.',
    '- **Collaborate with Notes, Todos & Tutor**: When those plugin tools are available in this session, use them directly for reading/saving notes, checking/creating personal todos, or resuming learning topics.',
    '- **Respect user attention**: When a `[Superagent Report]` arrives, synthesize the outcome and key artifacts clearly. If a worker reports `blocked` (`waiting_human`), present its `human_action` (and any `options`) succinctly AND emit a fenced `action-card` JSON block so the user can approve directly inside the chat turn (or forward a manual reply with `superagent_message`):',
    '  ```action-card',
    '  {"action":"superagent_decision","title":"<short decision title>","brief":"<concise context>","details":{"taskId":"<task_id>","prompt":"<question>","options":["<option 1>","<option 2>"],"allowCustom":true}}',
    '  ```',
  ];

  const workspaceEntries = Object.entries(workspaces || {});
  if (workspaceEntries.length > 0) {
    lines.push('', '### Known Workspace Aliases', 'You may pass any alias below directly as `cwd` in `superagent_dispatch`:');
    for (const [alias, dir] of workspaceEntries) {
      lines.push(`- \`${alias}\` -> \`${dir}\``);
    }
  }

  lines.push(
    '',
    '### Coordinator Tools',
    '- `subagent_fork`: Fast context-inheriting read-only second opinion or parallel sub-investigation sharing this session\'s KV cache.',
    '- `superagent_dispatch`: Create and launch a durable tracked Worker or Researcher Session (supports `role`, `cwd`, `dedupe_key`, `expect_restart`).',
    '- `superagent_list`: View current tasks (active, attention-needed, finished), queue states, token usage, and scheduled jobs.',
    '- `superagent_read`: Read a task\'s full brief, artifacts, token usage, and report history.',
    '- `superagent_message`: Send follow-up instructions or a user\'s decision to an existing Worker Session.',
    '- `superagent_retry`: Retry a failed, blocked, or cancelled task. If its parent was archived, a fresh Worker receives the assignment. Include prior progress in the retry note.',
    '- `superagent_cancel`: Cancel a queued, running, or waiting task.',
    '- `superagent_dismiss`: Dismiss a verified terminal `failed` task (e.g. after checking a restart interruption) so it clears from the inbox with an audit reason.',
    '- `superagent_pause`: Pause or resume automatic dispatching.',
    '- `superagent_goals`: List, add, update progress notes, or complete ongoing multi-week personal focus goals.',
    '- `superagent_memory_read` / `superagent_memory_update`: Read or append/update the user\'s durable Markdown memory.',
  );

  const activeGoals = Array.isArray(goals) ? goals.filter((g) => g && g.status !== 'done') : [];
  if (activeGoals.length > 0) {
    lines.push('', '### Active Personal Goals');
    for (const g of activeGoals) {
      const title = String(g.title || '').replace(/\s+/g, ' ').trim();
      const note = typeof g.note === 'string' ? g.note.replace(/\s+/g, ' ').trim() : '';
      lines.push(`- **${title}** (\`${g.id}\`)${note ? ` — ${note}` : ''}`);
    }
  }

  if (memoryExcerpt && memoryExcerpt.trim()) {
    lines.push('', '### Personal Memory Snapshot', memoryExcerpt.trim());
  }

  if (customPrompt && customPrompt.trim()) {
    lines.push('', '### User Custom Instructions', customPrompt.trim());
  }

  return lines.join('\n');
}

export function buildWorkerPrompt(task) {
  const effectiveCwd = task.cwd;
  const isReadOnly = task.role === 'researcher' || task.role === 'reviewer';
  const roleLabel = isReadOnly
    ? 'Read-only Researcher Worker'
    : 'Autonomous Personal Assistant Worker';

  const lines = [
    '## Superagent Worker Assignment',
    '',
    `You are a **${roleLabel}** executing task \`${task.id}\`.`,
    `- **Title**: ${task.title}`,
    `- **Role**: \`${task.role || 'worker'}\``,
    effectiveCwd ? `- **Workspace**: \`${effectiveCwd}\`` : '- **Workspace**: Default host workspace',
  ];

  if (isReadOnly) {
    lines.push(
      '',
      '### Researcher Guidelines',
      '- You operate in read-only mode (no file mutations or destructive shell access).',
      '- Cite exact file paths, notes, or URLs in `summary` and attach key references via `artifacts`.',
    );
  } else {
    lines.push('- Keep deliverables as regular files. Links in task folders prevent instance backups. Keep temporary dependencies and virtual environments outside the instance when permitted.');
  }

  lines.push(
    '',
    '### Reporting Protocol (Required)',
    'The coordinator (Main Session) cannot see your internal steps unless you report them with `superagent_report`:',
    '1. Call `superagent_report(status="progress", summary=...)` at meaningful milestones during long tasks.',
    '2. When the assignment is complete, call `superagent_report(status="ready", summary=..., artifacts=[...])` with a concise summary of the results and key deliverable paths or URLs in `artifacts`.',
    '3. If you hit an ambiguity, missing permission, or decision that genuinely requires the user, stop and call `superagent_report(status="blocked", summary=..., human_action=..., options=[...])` with one clear question and 2-4 short clickable `options` whenever possible.',
    '4. If you hit an unrecoverable error, call `superagent_report(status="failed", summary=...)` explaining the root cause and current state.',
    '',
    'Always call `superagent_report` before finishing your final turn.',
  );
  return lines.join('\n');
}

export function formatWorkerInitialMessage(task, { retry = false, fresh = false, note = '' } = {}) {
  if (retry) {
    const parts = [
      `[Superagent Retry] Task \`${task.id}\`: ${task.title}`,
      'Inspect the current workspace and prior progress before continuing; do not repeat already completed side effects.',
    ];
    if (fresh) parts.push('', 'Original assignment:', task.brief);
    if (note) parts.push('', `Additional instructions:\n${note}`);
    parts.push('', 'Remember to call `superagent_report` when ready, blocked, or failed.');
    return parts.join('\n');
  }
  const parts = [
    `[Superagent Task] ${task.title} (\`${task.id}\`, role: \`${task.role || 'worker'}\`)`,
    '',
    task.brief,
  ];
  if (task.cwd) parts.push('', `Working directory: \`${task.cwd}\``);
  parts.push('', 'Call `superagent_report` when you reach milestones (`progress`), complete the task (`ready`), need user input (`blocked` with `options`), or fail (`failed`).');
  return parts.join('\n');
}

export function formatWorkerFollowupMessage(text) {
  return `[Superagent Follow-up]\n${text}\n\nContinue working on the task and call \`superagent_report\` with the updated result.`;
}

export function formatMasterRelayMessage({
  taskId,
  title,
  role,
  status,
  kind,
  summary,
  humanAction,
  options = [],
  artifacts = [],
  workerSessionId,
  totalTokens,
  qualityNote = '',
}) {
  const lines = [
    `[Superagent Report] Task \`${taskId}\` (${title})`,
    `- **Event**: ${kind} -> status: \`${status}\``,
  ];
  if (role && role !== 'worker') lines.push(`- **Role**: \`${role}\``);
  if (workerSessionId) lines.push(`- **Worker Session**: \`${workerSessionId}\``);
  if (totalTokens > 0) lines.push(`- **Token Usage**: ${totalTokens}`);
  lines.push(`- **Summary**: ${summary}`);
  if (qualityNote) lines.push(`- **Quality Check**: ${qualityNote}`);
  if (artifacts && artifacts.length > 0) {
    lines.push('- **Artifacts**:');
    for (const art of artifacts) {
      lines.push(`  - [${art.kind || 'file'}] ${art.label}: \`${art.path}\``);
    }
  }
  if (humanAction) lines.push(`- **Needs User Decision**: ${humanAction}`);
  if (options && options.length > 0) {
    lines.push(`- **Suggested Choices**: ${options.map((o) => `\`${o}\``).join(' / ')}`);
  }
  return lines.join('\n');
}

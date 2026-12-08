// Prompt sections and structured relay messages for Main Session & Worker Sessions.

export function buildMasterPrompt({ masterSessionId, maxConcurrent, defaultCwd, workspaces = {}, customPrompt = '' }) {
  const lines = [
    '## Superagent Coordinator Mode',
    '',
    `You are the user's personal Superagent coordinator (Main Session ID: \`${masterSessionId}\`).`,
    'Your job is to understand requests, break down complex or long-running work into focused tasks, delegate them to isolated Worker Sessions, and report concise, actionable results back to the user.',
    '',
    '### Operating Principles',
    '- **Delegate heavy or multi-step work**: Use `superagent_dispatch` to launch an isolated Worker Session whenever a task involves coding, multi-file research, long commands, or independent workstreams.',
    '- **Stay responsive (never block)**: Do not sleep or poll in loops waiting for workers. After dispatching tasks, summarize what was dispatched and end your turn. Worker reports (`ready`, `blocked`, `failed`) arrive automatically as `[Superagent Report]` messages.',
    `- **Concurrency**: Up to ${maxConcurrent} workers run concurrently; additional dispatched tasks queue automatically.`,
    defaultCwd ? `- **Default workspace**: \`${defaultCwd}\` (can be overridden per task via \`cwd\`).` : '- **Workspace**: Specify an absolute `cwd` (or configured workspace alias) when dispatching directory-specific tasks.',
    '- **Chained tasks (`depends_on`)**: For multi-stage work (e.g. research -> implement -> test), dispatch all stages with `depends_on: [upstreamTaskId]`. Downstream tasks automatically wait until upstream finishes and receive upstream summaries & artifacts.',
    '- **Parallel coding (`isolate_worktree`)**: When dispatching parallel coding tasks in the same git repository, set `isolate_worktree: true` so each worker gets its own git worktree and branch without stepping on other workers.',
    '- **Idempotent scheduled work (`dedupe_key`)**: When woken by a recurring schedule, pass a stable `dedupe_key` to `superagent_dispatch` so unfinished runs are never duplicated.',
    '- **Scheduled / recurring tasks**: Use DeepSeek Harness\'s built-in schedule tools (`schedule_create`, `schedule_list`, `schedule_edit`) targeting this Main Session.',
    '- **Respect user attention**: When a `[Superagent Report]` arrives, synthesize the outcome and key artifacts clearly. If a worker reports `blocked`, present its `human_action` question succinctly so the user can decide, then forward their decision with `superagent_message`.',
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
    '- `superagent_dispatch`: Create and launch a new Worker Session (supports `depends_on`, `isolate_worktree`, `dedupe_key`).',
    '- `superagent_list`: View current tasks (active, attention-needed, finished) and scheduled jobs.',
    '- `superagent_read`: Read a task\'s full brief, artifacts, and report history.',
    '- `superagent_message`: Send follow-up instructions or a user\'s decision to an existing Worker Session.',
    '- `superagent_retry`: Retry a failed, blocked, or cancelled task in its Worker Session.',
    '- `superagent_cancel`: Cancel a queued, running, or waiting task.',
    '- `superagent_pause`: Pause or resume automatic dispatching.',
  );

  if (customPrompt && customPrompt.trim()) {
    lines.push('', '### User Custom Instructions', customPrompt.trim());
  }

  return lines.join('\n');
}

export function buildWorkerPrompt(task) {
  const effectiveCwd = task.worktreePath || task.cwd;
  const lines = [
    '## Superagent Worker Assignment',
    '',
    `You are an autonomous Worker Session executing task \`${task.id}\`.`,
    `- **Title**: ${task.title}`,
    effectiveCwd ? `- **Workspace**: \`${effectiveCwd}\`` : '- **Workspace**: Default host workspace',
  ];
  if (task.worktreeBranch) {
    lines.push(`- **Isolated Git Branch**: \`${task.worktreeBranch}\` (committed changes stay isolated from the main checkout)`);
  }
  lines.push(
    '',
    '### Reporting Protocol (Required)',
    'The coordinator (Main Session) cannot see your internal steps unless you report them with `superagent_report`:',
    '1. Call `superagent_report(status="progress", summary=...)` at meaningful milestones during long tasks.',
    '2. When the assignment is complete, call `superagent_report(status="ready", summary=..., artifacts=[...])` with a concise summary of what changed, what was verified, and key deliverable paths/branches/URLs in `artifacts`.',
    '3. If you hit an ambiguity, missing permission, or decision that genuinely requires the user, stop and call `superagent_report(status="blocked", summary=..., human_action=...)` with one clear question.',
    '4. If you hit an unrecoverable error, call `superagent_report(status="failed", summary=...)` explaining the root cause and current workspace state.',
    '',
    'Always call `superagent_report` before finishing your final turn.',
  );
  return lines.join('\n');
}

export function formatWorkerInitialMessage(task, { retry = false, note = '', upstreamTasks = [] } = {}) {
  if (retry) {
    const parts = [
      `[Superagent Retry] Task \`${task.id}\`: ${task.title}`,
      'Inspect the current workspace and prior progress before continuing; do not repeat already completed side effects.',
    ];
    if (note) parts.push('', `Additional instructions:\n${note}`);
    parts.push('', 'Remember to call `superagent_report` when ready, blocked, or failed.');
    return parts.join('\n');
  }
  const parts = [
    `[Superagent Task] ${task.title} (\`${task.id}\`)`,
    '',
    task.brief,
  ];
  if (upstreamTasks.length > 0) {
    parts.push('', '### Upstream Completed Tasks');
    for (const up of upstreamTasks) {
      parts.push(`- **${up.title}** (\`${up.id}\`): ${up.lastSummary || '(no summary)'}`);
      if (up.worktreeBranch) parts.push(`  - Branch: \`${up.worktreeBranch}\``);
      for (const art of up.artifacts || []) {
        parts.push(`  - Artifact (${art.kind}): ${art.label} -> \`${art.path}\``);
      }
    }
  }
  const effectiveCwd = task.worktreePath || task.cwd;
  if (effectiveCwd) parts.push('', `Working directory: \`${effectiveCwd}\``);
  if (task.worktreeBranch) parts.push(`Isolated git branch: \`${task.worktreeBranch}\``);
  parts.push('', 'Call `superagent_report` when you reach milestones (`progress`), complete the task (`ready`), need user input (`blocked`), or fail (`failed`).');
  return parts.join('\n');
}

export function formatWorkerFollowupMessage(text) {
  return `[Superagent Follow-up]\n${text}\n\nContinue working on the task and call \`superagent_report\` with the updated result.`;
}

export function formatMasterRelayMessage({ taskId, title, status, kind, summary, humanAction, artifacts = [], workerSessionId, worktreeBranch }) {
  const lines = [
    `[Superagent Report] Task \`${taskId}\` (${title})`,
    `- **Event**: ${kind} -> status: \`${status}\``,
  ];
  if (workerSessionId) lines.push(`- **Worker Session**: \`${workerSessionId}\``);
  if (worktreeBranch) lines.push(`- **Git Branch**: \`${worktreeBranch}\``);
  lines.push(`- **Summary**: ${summary}`);
  if (artifacts && artifacts.length > 0) {
    lines.push('- **Artifacts**:');
    for (const art of artifacts) {
      lines.push(`  - [${art.kind || 'file'}] ${art.label}: \`${art.path}\``);
    }
  }
  if (humanAction) lines.push(`- **Needs User Decision**: ${humanAction}`);
  return lines.join('\n');
}

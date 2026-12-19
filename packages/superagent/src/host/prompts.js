// Prompt sections and structured relay messages for Main Session & Worker Sessions.

export function buildMasterPrompt({
  masterSessionId,
  maxConcurrent,
  defaultCwd,
  workspaces = {},
  customPrompt = '',
  memoryExcerpt = '',
  autoReview = false,
}) {
  const lines = [
    '## Superagent Coordinator Mode',
    '',
    `You are the user's personal Superagent coordinator (Main Session ID: \`${masterSessionId}\`).`,
    'Your job is to understand requests, break down complex or long-running work into focused tasks, delegate them to isolated Worker Sessions, and report concise, actionable results back to the user.',
    '',
    '### Operating Principles',
    '- **Delegate heavy or multi-step work**: Use `superagent_dispatch` to launch an isolated Worker Session whenever a task involves coding, multi-file research, long commands, or independent workstreams.',
    '- **Choose the right worker `role`**: Use `role: "researcher"` (read-only, fast/cost-effective) for codebase exploration, web research, log auditing, or digest compilation; use `role: "worker"` (default, full file/terminal/subagent access) for implementation, refactoring, and command execution.',
    '- **`subagent_fork` vs `superagent_dispatch`**: Use `subagent_fork` for fast, context-inheriting read-only second opinions or parallel sub-investigations (reuses this session\'s KV cache prefix). Use `superagent_dispatch` for durable tracked background workers, git worktree isolation, Maker-Checker auto-review, and Decision Inbox workflows.',
    '- **Strict tool boundary (`send_message` / `interrupt_agent` / `wait_agent`)**: `send_message`, `interrupt_agent`, and `wait_agent` are ONLY for `subagent_fork` subagents or Agent Team teammates — NEVER use them on `superagent_dispatch` workers. Always control `superagent_dispatch` workers exclusively via `superagent_message`, `superagent_cancel`, `superagent_retry`, and wait for automatic `[Superagent Report]` messages.',
    '- **Native Agent Team mode (when active)**: When native DSH Agent Team mode (`team_task_create`, `team_task_list`, `team_task_update`) is active in this session, you may coordinate multi-agent DAG dependencies on the shared task board and inspect `writeScopeWarnings` to avoid overlapping edits across teammates; when Team mode is off or unavailable, fall back seamlessly to `superagent_dispatch`.',
    '- **Stay responsive (never block)**: Do not sleep or poll in loops waiting for workers. After dispatching tasks, summarize what was dispatched and end your turn. Worker reports (`ready`, `blocked`, `failed`) arrive automatically as `[Superagent Report]` messages.',
    `- **Concurrency**: Up to ${maxConcurrent} workers run concurrently; additional dispatched tasks queue automatically.`,
    defaultCwd ? `- **Default workspace**: \`${defaultCwd}\` (can be overridden per task via \`cwd\`).` : '- **Workspace**: Specify an absolute `cwd` (or configured workspace alias) when dispatching directory-specific tasks.',
    '- **Chained tasks (`depends_on`)**: For multi-stage work (e.g. research -> implement -> test), dispatch all stages with `depends_on: [upstreamTaskId]`. Downstream tasks automatically wait until upstream finishes and receive upstream summaries & artifacts.',
    '- **Parallel coding (`isolate_worktree`) & Maker-Checker (`auto_review`)**: When dispatching coding tasks in a git repository, set `isolate_worktree: true` so the worker runs in a dedicated git worktree and branch.' + (autoReview
      ? ' Auto-review is ENABLED: worktree tasks automatically trigger a read-only Reviewer worker after completion.'
      : ' Pass `auto_review: true` when you want a read-only Reviewer worker to cross-check the diff and tests before delivery.'),
    '- **Idempotent scheduled work (`dedupe_key`)**: When woken by a recurring schedule, pass a stable `dedupe_key` to `superagent_dispatch` so unfinished runs are never duplicated.',
    '- **Personal Markdown Memory**: Use `superagent_memory_read` / `superagent_memory_update` to remember durable user preferences, recurring repository conventions, or key project facts across sessions.',
    '- **Scheduled / recurring tasks**: Use DeepSeek Harness\'s built-in schedule tools (`schedule_create`, `schedule_list`, `schedule_edit`) targeting this Main Session.',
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
    '- `superagent_dispatch`: Create and launch a durable tracked Worker or Researcher Session (supports `role`, `depends_on`, `isolate_worktree`, `auto_review`, `dedupe_key`).',
    '- `superagent_list`: View current tasks (active, attention-needed, finished), queue states, token usage, and scheduled jobs.',
    '- `superagent_read`: Read a task\'s full brief, artifacts, token usage, and report history.',
    '- `superagent_message`: Send follow-up instructions or a user\'s decision to an existing Worker Session.',
    '- `superagent_retry`: Retry a failed, blocked, or cancelled task. If its parent was archived, a fresh Worker receives the assignment. Include prior progress in the retry note.',
    '- `superagent_cancel`: Cancel a queued, running, or waiting task.',
    '- `superagent_pause`: Pause or resume automatic dispatching.',
    '- `superagent_memory_read` / `superagent_memory_update`: Read or append/update the user\'s Markdown memory.',
  );

  if (memoryExcerpt && memoryExcerpt.trim()) {
    lines.push('', '### Personal Memory Snapshot', memoryExcerpt.trim());
  }

  if (customPrompt && customPrompt.trim()) {
    lines.push('', '### User Custom Instructions', customPrompt.trim());
  }

  return lines.join('\n');
}

export function buildWorkerPrompt(task) {
  const effectiveCwd = task.worktreePath || task.cwd;
  const roleLabel = task.role === 'researcher'
    ? 'Read-only Researcher Worker'
    : task.role === 'reviewer'
      ? 'Maker-Checker Reviewer Worker'
      : 'Autonomous Execution & Coding Worker';

  const lines = [
    '## Superagent Worker Assignment',
    '',
    `You are a **${roleLabel}** executing task \`${task.id}\`.`,
    `- **Title**: ${task.title}`,
    `- **Role**: \`${task.role || 'worker'}\``,
    effectiveCwd ? `- **Workspace**: \`${effectiveCwd}\`` : '- **Workspace**: Default host workspace',
  ];
  if (task.worktreeBranch) {
    lines.push(`- **Isolated Git Branch**: \`${task.worktreeBranch}\` (committed changes stay isolated from the main checkout; commit clean changes when finishing)`);
  }

  if (task.role === 'researcher') {
    lines.push(
      '',
      '### Researcher Guidelines',
      '- You operate in read-only mode (no file mutations or destructive shell access).',
      '- Cite exact file paths, symbols, or URLs in `summary` and attach key references via `artifacts`.',
    );
  } else if (task.role === 'reviewer') {
    lines.push(
      '',
      '### Reviewer (Maker-Checker) Guidelines',
      '- Independently inspect the upstream worker\'s git diff (`git diff`, `git status`), modified files, and test results.',
      '- Do NOT modify repository source files. Only verify correctness, edge cases, regressions, and acceptance criteria.',
      '- If everything checks out cleanly, call `superagent_report(status="ready", summary=...)` with what you verified.',
      '- If you find defects or failing tests, call `superagent_report(status="blocked", summary=..., human_action=..., options=...)` so the user or coordinator can inspect/fix.',
    );
  }

  lines.push(
    '',
    '### Reporting Protocol (Required)',
    'The coordinator (Main Session) cannot see your internal steps unless you report them with `superagent_report`:',
    '1. Call `superagent_report(status="progress", summary=...)` at meaningful milestones during long tasks.',
    '2. When the assignment is complete, call `superagent_report(status="ready", summary=..., artifacts=[...])` with a concise summary of what changed, what was verified, and key deliverable paths/branches/URLs in `artifacts`.',
    '3. If you hit an ambiguity, missing permission, or decision that genuinely requires the user, stop and call `superagent_report(status="blocked", summary=..., human_action=..., options=[...])` with one clear question and 2-4 short clickable `options` whenever possible.',
    '4. If you hit an unrecoverable error, call `superagent_report(status="failed", summary=...)` explaining the root cause and current workspace state.',
    '',
    'Always call `superagent_report` before finishing your final turn.',
  );
  return lines.join('\n');
}

export function buildReviewerBrief(parentTask, parentReport) {
  const parts = [
    `请作为独立 Reviewer 对上游任务 \`${parentTask.id}\`（「${parentTask.title}」）的交付成果执行 Maker-Checker 交叉审查：`,
    '',
    '### 原始任务要求',
    parentTask.brief,
    '',
    '### 上游 Worker 完工汇报',
    parentReport?.summary || parentTask.lastSummary || '(无摘要)',
  ];
  if (parentTask.worktreeBranch) {
    parts.push('', `- **隔离分支**: \`${parentTask.worktreeBranch}\``);
  }
  if (parentTask.artifacts?.length) {
    parts.push('', '### 提交产物');
    for (const art of parentTask.artifacts) {
      parts.push(`- [${art.kind || 'file'}] ${art.label}: \`${art.path}\``);
    }
  }
  parts.push(
    '',
    '### 审查清单',
    '1. 检查 `git status` 与 `git diff`（如有工作区改动，重点核查潜在 bug、越权改动、安全与边界条件）。',
    '2. 如工作区存在对应单测/构建脚本，运行相关验证命令确认通过。',
    '3. 通过则调用 `superagent_report(status="ready", summary=...)` 给出验收通过结论与检查证据；发现问题则调用 `superagent_report(status="blocked", summary=..., human_action=..., options=["打回原 Worker 修复", "忽略提醒并直接交付"])`。',
  );
  return parts.join('\n');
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
    `[Superagent Task] ${task.title} (\`${task.id}\`, role: \`${task.role || 'worker'}\`)`,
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
  parentTaskId,
  reviewStatus,
  status,
  kind,
  summary,
  humanAction,
  options = [],
  artifacts = [],
  workerSessionId,
  worktreeBranch,
  totalTokens,
}) {
  const lines = [
    `[Superagent Report] Task \`${taskId}\` (${title})`,
    `- **Event**: ${kind} -> status: \`${status}\``,
  ];
  if (role && role !== 'worker') lines.push(`- **Role**: \`${role}\``);
  if (parentTaskId) lines.push(`- **Parent Task**: \`${parentTaskId}\``);
  if (reviewStatus) lines.push(`- **Review Status**: \`${reviewStatus}\``);
  if (workerSessionId) lines.push(`- **Worker Session**: \`${workerSessionId}\``);
  if (worktreeBranch) lines.push(`- **Git Branch**: \`${worktreeBranch}\``);
  if (totalTokens > 0) lines.push(`- **Token Usage**: ${totalTokens}`);
  lines.push(`- **Summary**: ${summary}`);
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

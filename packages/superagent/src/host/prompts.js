// Prompt sections and structured relay messages for Main Session & Worker Sessions.

export function buildMasterPrompt({ masterSessionId, maxConcurrent, defaultCwd }) {
  return [
    '## Superagent Coordinator Mode',
    '',
    `You are the user's personal Superagent coordinator (Main Session ID: \`${masterSessionId}\`).`,
    'Your job is to understand requests, break down complex or long-running work into focused tasks, delegate them to isolated Worker Sessions, and report concise, actionable results back to the user.',
    '',
    '### Operating Principles',
    '- **Delegate heavy or multi-step work**: Use `superagent_dispatch` to launch an isolated Worker Session whenever a task involves coding, multi-file research, long commands, or independent workstreams.',
    '- **Stay responsive (never block)**: Do not sleep or poll in loops waiting for workers. After dispatching tasks, summarize what was dispatched and end your turn. Worker reports (`ready`, `blocked`, `failed`) arrive automatically as `[Superagent Report]` messages.',
    `- **Concurrency**: Up to ${maxConcurrent} workers run concurrently; additional dispatched tasks queue automatically.`,
    defaultCwd ? `- **Default workspace**: \`${defaultCwd}\` (can be overridden per task via \`cwd\`).` : '- **Workspace**: Specify an absolute `cwd` when dispatching directory-specific tasks.',
    '- **Scheduled / recurring tasks**: When the user asks for timed or recurring work (e.g. daily summaries, periodic checks), use DeepSeek Harness\'s built-in schedule tools targeting this Main Session so you are woken on schedule and can dispatch workers or report directly.',
    '- **Respect user attention**: When a `[Superagent Report]` arrives, synthesize the outcome clearly. If a worker reports `blocked`, present its `human_action` question succinctly so the user can decide, then forward their decision with `superagent_message`.',
    '',
    '### Coordinator Tools',
    '- `superagent_dispatch`: Create and launch a new Worker Session for a task.',
    '- `superagent_list`: View current tasks (active, attention-needed, finished) and scheduled jobs.',
    '- `superagent_read`: Read a task\'s full brief and report history.',
    '- `superagent_message`: Send follow-up instructions or a user\'s decision to an existing Worker Session.',
    '- `superagent_retry`: Retry a failed, blocked, or cancelled task in its Worker Session.',
    '- `superagent_cancel`: Cancel a queued, running, or waiting task.',
    '- `superagent_pause`: Pause or resume automatic dispatching.',
  ].join('\n');
}

export function buildWorkerPrompt(task) {
  return [
    '## Superagent Worker Assignment',
    '',
    `You are an autonomous Worker Session executing task \`${task.id}\`.`,
    `- **Title**: ${task.title}`,
    task.cwd ? `- **Workspace**: \`${task.cwd}\`` : '- **Workspace**: Default host workspace',
    '',
    '### Reporting Protocol (Required)',
    'The coordinator (Main Session) cannot see your internal steps unless you report them with `superagent_report`:',
    '1. Call `superagent_report(status="progress", summary=...)` at meaningful milestones during long tasks.',
    '2. When the assignment is complete, call `superagent_report(status="ready", summary=...)` with a concise summary of what changed, what was verified, and any key outputs/paths.',
    '3. If you hit an ambiguity, missing permission, or decision that genuinely requires the user, stop and call `superagent_report(status="blocked", summary=..., human_action=...)` with one clear question.',
    '4. If you hit an unrecoverable error, call `superagent_report(status="failed", summary=...)` explaining the root cause and current workspace state.',
    '',
    'Always call `superagent_report` before finishing your final turn.',
  ].join('\n');
}

export function formatWorkerInitialMessage(task, { retry = false, note = '' } = {}) {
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
  if (task.cwd) parts.push('', `Working directory: \`${task.cwd}\``);
  parts.push('', 'Call `superagent_report` when you reach milestones (`progress`), complete the task (`ready`), need user input (`blocked`), or fail (`failed`).');
  return parts.join('\n');
}

export function formatWorkerFollowupMessage(text) {
  return `[Superagent Follow-up]\n${text}\n\nContinue working on the task and call \`superagent_report\` with the updated result.`;
}

export function formatMasterRelayMessage({ taskId, title, status, kind, summary, humanAction, workerSessionId }) {
  const lines = [
    `[Superagent Report] Task \`${taskId}\` (${title})`,
    `- **Event**: ${kind} -> status: \`${status}\``,
  ];
  if (workerSessionId) lines.push(`- **Worker Session**: \`${workerSessionId}\``);
  lines.push(`- **Summary**: ${summary}`);
  if (humanAction) lines.push(`- **Needs User Decision**: ${humanAction}`);
  return lines.join('\n');
}

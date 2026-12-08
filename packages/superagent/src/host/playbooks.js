import { fail } from './store.js';

export const PLAYBOOKS = [
  {
    id: 'daily-briefing',
    title: '每日晨间简报',
    titleEn: 'Daily Morning Briefing',
    description: '每天定时梳理未完成任务、近期产出、个人记忆重点与今日待办优先级。',
    descriptionEn: 'Synthesize active tasks, recent deliverables, personal memory, and top 3 daily priorities.',
    defaultKind: 'daily',
    defaultTime: '09:00',
    defaultWeekdays: [1, 2, 3, 4, 5],
    needsTopic: false,
    needsCwd: false,
    dedupeKey: 'playbook:daily-briefing',
    buildPrompt: ({ cwd }) => [
      '[Scheduled Playbook: daily-briefing]',
      '请作为个人总管完成今日晨间简报：',
      '1. 调用 `superagent_list` 检查当前正在运行、待决策（`waiting_human`）或失败的任务，以及近期已完成交付。',
      '2. 调用 `superagent_memory_read` 读取个人记忆里的近期关注点与偏好。',
      cwd ? `3. 如需结合项目动态，可派发一个 \`role: "researcher"\`、\`dedupe_key: "playbook:daily-briefing"\` 的只读调研 Worker 检查工作区 \`${cwd}\` 的最近提交与待办。` : '3. 如有可用待办/笔记工具，也顺便汇总今日到期事项。',
      '4. 最后给我一份不超过 10 行的「今日 Top 3 优先事项 + 需要你拍板的事项」简报。',
    ].join('\n'),
  },
  {
    id: 'weekly-review',
    title: '每周五周报与复盘',
    titleEn: 'Weekly Review & Digest',
    description: '每周五自动归纳本周已完成任务、关键产物与待收尾分支，并将有效经验沉淀至记忆。',
    descriptionEn: 'Summarize completed tasks, deliverables, open branches, and distill lasting takeaways into memory.',
    defaultKind: 'weekly',
    defaultTime: '17:30',
    defaultWeekdays: [5],
    needsTopic: false,
    needsCwd: false,
    dedupeKey: 'playbook:weekly-review',
    buildPrompt: () => [
      '[Scheduled Playbook: weekly-review]',
      '请执行每周复盘任务：',
      '1. 调用 `superagent_list(limit=100)` 整理本周已完成、待决策及失败的任务和交付产物。',
      '2. 若发现重要项目结论或长期偏好变化，使用 `superagent_memory_update` 将精炼总结追加到个人记忆。',
      '3. 输出结构化周报（本周交付、遗留风险与下周建议优先项）。',
    ].join('\n'),
  },
  {
    id: 'repo-health-check',
    title: '代码仓库巡检',
    titleEn: 'Repo Health Check',
    description: '定期以只读 Researcher 身份检查指定仓库的 git 状态、测试健康度与新增 TODO/风险。',
    descriptionEn: 'Periodically run a read-only researcher worker to inspect git status, test health, and TODOs.',
    defaultKind: 'weekly',
    defaultTime: '09:30',
    defaultWeekdays: [1],
    needsTopic: false,
    needsCwd: true,
    dedupeKey: 'playbook:repo-health',
    buildPrompt: ({ cwd }) => [
      '[Scheduled Playbook: repo-health-check]',
      `请通过 \`superagent_dispatch\` 派发一个只读调研任务（\`role: "researcher"\`, \`dedupe_key: "playbook:repo-health"\`${cwd ? `, \`cwd: "${cwd}"\`` : ''}）：`,
      '- 检查当前仓库的 git 分支与工作区整洁度、最近 7 天提交概要、核心测试通过情况以及新引入的高风险 TODO。',
      '- 总结完后先结束当前轮次，待 Worker 汇报后再给我巡检结论。',
    ].join('\n'),
  },
  {
    id: 'topic-radar',
    title: '专题追踪雷达',
    titleEn: 'Topic Research Radar',
    description: '围绕你指定的主题或技术方向定期检索最新动态，形成简洁简报。',
    descriptionEn: 'Track updates on a topic you care about and compile a concise digest.',
    defaultKind: 'daily',
    defaultTime: '20:00',
    defaultWeekdays: [1, 4],
    needsTopic: true,
    needsCwd: false,
    dedupeKey: 'playbook:topic-radar',
    buildPrompt: ({ topic }) => {
      const targetTopic = topic || '个人记忆中关注的重点技术与项目方向';
      return [
        '[Scheduled Playbook: topic-radar]',
        `请派发一个只读调研 Worker（\`role: "researcher"\`, \`dedupe_key: "playbook:topic-radar"\`），围绕主题「${targetTopic}」检索最新进展、关键变化与可行建议，汇总成简明简报后汇报。`,
      ].join('\n');
    },
  },
];

function validateTimeZone(tz) {
  const clean = typeof tz === 'string' && tz.trim() ? tz.trim() : 'Asia/Shanghai';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean }).format(new Date());
    return clean;
  } catch {
    throw fail(`无效的时区标识：${clean}`);
  }
}

function normalizeTimeHHMMSS(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!match) throw fail('时间格式无效，请使用 HH:mm（例如 09:00）');
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = Number(match[3] || 0);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
    throw fail('时间超出合法范围');
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function buildPlaybookScheduleRequest(
  playbookId,
  { timeZone = 'Asia/Shanghai', time, weekdays, cwd, topic, masterSessionId, masterPreset } = {},
) {
  const playbook = PLAYBOOKS.find((p) => p.id === playbookId);
  if (!playbook) throw fail(`未知剧本：${playbookId}`, 404);

  const tz = validateTimeZone(timeZone);
  const normalizedTime = normalizeTimeHHMMSS(time || playbook.defaultTime);
  const cleanTopic = typeof topic === 'string' ? topic.trim() : '';
  const cleanCwd = typeof cwd === 'string' ? cwd.trim() : '';

  let timing;
  if (Array.isArray(weekdays) && weekdays.length > 0) {
    const validDays = [...new Set(weekdays.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
    if (!validDays.length) throw fail('weekdays 必须包含 1-7 之间的有效星期');
    timing = {
      kind: 'weekly',
      weekly: { time: normalizedTime, time_zone: tz, weekdays: validDays },
    };
  } else if (playbook.defaultKind === 'weekly') {
    timing = {
      kind: 'weekly',
      weekly: { time: normalizedTime, time_zone: tz, weekdays: playbook.defaultWeekdays },
    };
  } else {
    timing = {
      kind: 'daily',
      daily: { time: normalizedTime, time_zone: tz },
    };
  }

  const title = cleanTopic ? `${playbook.title} · ${cleanTopic.slice(0, 40)}` : playbook.title;
  const target = masterSessionId
    ? { kind: 'session', sessionId: masterSessionId }
    : {
      kind: 'new_once',
      create: {
        ...(masterPreset ? { agentPreset: masterPreset } : {}),
        ...(cleanCwd ? { cwd: cleanCwd } : {}),
      },
    };

  return {
    title,
    prompt: playbook.buildPrompt({ cwd: cleanCwd, topic: cleanTopic }),
    timing,
    target,
  };
}

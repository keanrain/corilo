import { fail } from './store.js';

function normalizePlaybookLocale(locale) {
  return typeof locale === 'string' && /^en\b/i.test(locale.trim()) ? 'en' : 'zh';
}

export const PLAYBOOKS = [
  {
    id: 'daily-briefing',
    title: '每日晨间简报',
    titleEn: 'Daily Morning Briefing',
    description: '每天定时梳理未完成任务、待办到期项、学习复习进度、个人记忆重点与今日优先级。',
    descriptionEn: 'Synthesize active tasks, overdue/today todos, Learn Anything review progress, memory, and top 3 priorities.',
    defaultKind: 'daily',
    defaultTime: '09:00',
    defaultWeekdays: [1, 2, 3, 4, 5],
    needsTopic: false,
    needsCwd: false,
    dedupeKey: 'playbook:daily-briefing',
    buildPrompt: ({ cwd, locale = 'zh' } = {}) => {
      if (normalizePlaybookLocale(locale) === 'en') {
        const steps = [
          '[Playbook:daily-briefing]',
          'As my personal SuperAgent coordinator, compile today\'s morning briefing:',
          '1. Call `superagent_list` to review running, waiting-for-decision (`waiting_human`), failed, and recently completed tasks.',
          '2. Call `superagent_memory_read` to review active priorities and preferences from personal memory.',
          '3. If personal todo tools are available in this session, call `corilo_todos_list` to check overdue and due-today tasks.',
          '4. Only inside the authorized, bound SuperAgent Main Session (never from a subagent or unbound session), if learning tools are available, call `learning_topics_list` and `learning_summary` to summarize topics due for review today.',
        ];
        if (cwd) {
          steps.push(`5. If recent repository activity is relevant, dispatch a read-only researcher worker (\`role: "researcher"\`, \`dedupe_key: "playbook:daily-briefing"\`) to inspect recent commits and key changes in workspace \`${cwd}\`.`);
          steps.push('6. Present a concise briefing (at most 10 lines) covering Today\'s Top 3 Priorities, due todos/reviews, and any decisions waiting for me.');
        } else {
          steps.push('5. Present a concise briefing (at most 10 lines) covering Today\'s Top 3 Priorities, due todos/reviews, and any decisions waiting for me.');
        }
        return steps.join('\n');
      }
      const steps = [
        '[Playbook:daily-briefing]',
        '请作为个人总管完成今日晨间简报：',
        '1. 调用 `superagent_list` 检查当前正在运行、待决策（`waiting_human`）或失败的任务，以及近期已完成交付。',
        '2. 调用 `superagent_memory_read` 读取个人记忆里的近期关注点与偏好。',
        '3. 若当前会话已启用待办工具，调用 `corilo_todos_list` 检查已逾期（overdue）与今日到期（today）的个人待办事项。',
        '4. 仅在已授权且绑定的 SuperAgent 主会话中（切勿在子代理或未授权会话调用），若学习工具可用，调用 `learning_topics_list` 与 `learning_summary` 汇总今日待复习主题与学习进度。',
      ];
      if (cwd) {
        steps.push(`5. 如需结合项目动态，可派发一个 \`role: "researcher"\`、\`dedupe_key: "playbook:daily-briefing"\` 的只读调研 Worker 检查工作区 \`${cwd}\` 的最近提交与关键变更。`);
        steps.push('6. 最后给我一份不超过 10 行的「今日 Top 3 优先事项 + 到期待办/复习提醒 + 需要你拍板的事项」简报。');
      } else {
        steps.push('5. 最后给我一份不超过 10 行的「今日 Top 3 优先事项 + 到期待办/复习提醒 + 需要你拍板的事项」简报。');
      }
      return steps.join('\n');
    },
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
    buildPrompt: ({ locale = 'zh' } = {}) => {
      if (normalizePlaybookLocale(locale) === 'en') {
        return [
          '[Playbook:weekly-review]',
          'Run the weekly review and digest:',
          '1. Call `superagent_list(limit=100)` to gather completed, waiting-for-decision, and failed tasks along with their deliverables and open branches.',
          '2. If any lasting project conclusions or preference changes emerged, call `superagent_memory_update` to append a concise takeaway to personal memory.',
          '3. Present a structured weekly digest covering this week\'s deliverables, open risks, and recommended priorities for next week.',
        ].join('\n');
      }
      return [
        '[Playbook:weekly-review]',
        '请执行每周复盘任务：',
        '1. 调用 `superagent_list(limit=100)` 整理本周已完成、待决策及失败的任务和交付产物。',
        '2. 若发现重要项目结论或长期偏好变化，使用 `superagent_memory_update` 将精炼总结追加到个人记忆。',
        '3. 输出结构化周报（本周交付、遗留风险与下周建议优先项）。',
      ].join('\n');
    },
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
    buildPrompt: ({ cwd, locale = 'zh' } = {}) => {
      if (normalizePlaybookLocale(locale) === 'en') {
        return [
          '[Playbook:repo-health-check]',
          `Use \`superagent_dispatch\` to launch a read-only researcher worker (\`role: "researcher"\`, \`dedupe_key: "playbook:repo-health"\`${cwd ? `, \`cwd: "${cwd}"\`` : ''}):`,
          '- Inspect the repository\'s git branch and working-tree cleanliness, a summary of commits from the past 7 days, core test health, and any newly introduced high-risk TODOs.',
          '- End your turn after dispatching and summarize the health check findings once the worker reports back.',
        ].join('\n');
      }
      return [
        '[Playbook:repo-health-check]',
        `请通过 \`superagent_dispatch\` 派发一个只读调研任务（\`role: "researcher"\`, \`dedupe_key: "playbook:repo-health"\`${cwd ? `, \`cwd: "${cwd}"\`` : ''}）：`,
        '- 检查当前仓库的 git 分支与工作区整洁度、最近 7 天提交概要、核心测试通过情况以及新引入的高风险 TODO。',
        '- 总结完后先结束当前轮次，待 Worker 汇报后再给我巡检结论。',
      ].join('\n');
    },
  },
  {
    id: 'topic-radar',
    title: '专题追踪雷达',
    titleEn: 'Topic Research Radar',
    description: '围绕你指定的主题或技术方向定期检索最新动态，形成简洁简报。',
    descriptionEn: 'Track updates on a topic you care about and compile a concise digest.',
    defaultKind: 'weekly',
    defaultTime: '20:00',
    defaultWeekdays: [1, 4],
    needsTopic: true,
    needsCwd: false,
    dedupeKey: 'playbook:topic-radar',
    buildPrompt: ({ topic, locale = 'zh' } = {}) => {
      if (normalizePlaybookLocale(locale) === 'en') {
        const targetTopic = topic || 'the key technical topics and projects recorded in personal memory';
        return [
          '[Playbook:topic-radar]',
          `Dispatch a read-only researcher worker (\`role: "researcher"\`, \`dedupe_key: "playbook:topic-radar"\`) to investigate recent updates, key changes, and actionable takeaways for "${targetTopic}", then present a concise digest once it reports back.`,
        ].join('\n');
      }
      const targetTopic = topic || '个人记忆中关注的重点技术与项目方向';
      return [
        '[Playbook:topic-radar]',
        `请派发一个只读调研 Worker（\`role: "researcher"\`, \`dedupe_key: "playbook:topic-radar"\`），围绕主题「${targetTopic}」检索最新进展、关键变化与可行建议，汇总成简明简报后汇报。`,
      ].join('\n');
    },
  },
];

const PLAYBOOK_TAG_RE = /\[(?:Playbook:|Scheduled Playbook:\s*)([a-z0-9-]+)\]/i;
const WEEKDAY_LABELS = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' };
const WEEKDAY_LABELS_ZH = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };

export function matchPlaybookId(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.prompt === 'string') {
    const tagged = PLAYBOOK_TAG_RE.exec(entry.prompt);
    if (tagged && PLAYBOOKS.some((p) => p.id === tagged[1])) {
      return tagged[1];
    }
  }
  const title = typeof entry.title === 'string' ? entry.title.trim() : '';
  if (!title) return null;
  for (const pb of PLAYBOOKS) {
    if (title === pb.title || title === pb.titleEn || title.startsWith(`${pb.title} · `) || title.startsWith(`${pb.titleEn} · `)) {
      return pb.id;
    }
  }
  return null;
}

export function validateTimeZone(tz) {
  const clean = typeof tz === 'string' && tz.trim() ? tz.trim() : 'Asia/Shanghai';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean }).format(new Date());
    return clean;
  } catch {
    throw fail(`无效的时区标识：${clean}`);
  }
}

export function normalizeTimeHHMMSS(raw) {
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

export function normalizeWeekdays(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw fail('weekdays 必须包含 1-7 之间的有效星期');
  }
  const validDays = [...new Set(raw.map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
    .sort((a, b) => a - b);
  if (!validDays.length) throw fail('weekdays 必须包含 1-7 之间的有效星期');
  return validDays;
}

export function buildScheduleTiming(input = {}) {
  if (!input || typeof input !== 'object') throw fail('定时规则无效');
  const kind = typeof input.kind === 'string' ? input.kind.trim().toLowerCase() : '';
  if (kind === 'daily') {
    const src = input.daily && typeof input.daily === 'object' ? input.daily : input;
    const tz = validateTimeZone(src.time_zone ?? src.timeZone ?? input.timeZone);
    const time = normalizeTimeHHMMSS(src.time ?? input.time);
    return { kind: 'daily', daily: { time, time_zone: tz } };
  }
  if (kind === 'weekly') {
    const src = input.weekly && typeof input.weekly === 'object' ? input.weekly : input;
    const tz = validateTimeZone(src.time_zone ?? src.timeZone ?? input.timeZone);
    const time = normalizeTimeHHMMSS(src.time ?? input.time);
    const weekdays = normalizeWeekdays(src.weekdays ?? input.weekdays);
    return { kind: 'weekly', weekly: { time, time_zone: tz, weekdays } };
  }
  if (kind === 'cron') {
    const src = input.cron && typeof input.cron === 'object' ? input.cron : input;
    const tz = validateTimeZone(src.time_zone ?? src.timeZone ?? input.timeZone);
    const expression = typeof (src.expression ?? input.expression) === 'string'
      ? (src.expression ?? input.expression).trim()
      : '';
    if (!expression || expression.split(/\s+/).length !== 5) {
      throw fail('Cron 表达式必须为 5 段（分 时 日 月 周）');
    }
    return { kind: 'cron', cron: { expression, time_zone: tz } };
  }
  if (kind === 'every') {
    const rawSec = input.every_seconds ?? input.everySeconds;
    const seconds = Number(rawSec);
    if (!Number.isInteger(seconds) || seconds < 60) {
      throw fail('间隔时间必须为不少于 60 秒的整数');
    }
    return { kind: 'every', every_seconds: seconds };
  }
  if (kind === 'after') {
    const rawSec = input.after_seconds ?? input.afterSeconds;
    const seconds = Number(rawSec);
    if (!Number.isInteger(seconds) || seconds < 1) {
      throw fail('延迟秒数必须为正整数');
    }
    return { kind: 'after', after_seconds: seconds };
  }
  if (kind === 'at') {
    const at = input.at;
    if (typeof at === 'string' && at.trim()) {
      return { kind: 'at', at: at.trim() };
    }
    if (at && typeof at === 'object' && typeof at.date === 'string' && typeof at.time === 'string') {
      return {
        kind: 'at',
        at: {
          date: at.date.trim(),
          time: normalizeTimeHHMMSS(at.time),
          time_zone: validateTimeZone(at.time_zone ?? at.timeZone),
        },
      };
    }
    throw fail('绝对触发时间 at 格式无效');
  }
  if (kind === 'rrule') {
    const rrule = typeof input.rrule === 'string' ? input.rrule.trim() : '';
    if (!rrule) throw fail('RRULE 规则不能为空');
    return { kind: 'rrule', rrule };
  }
  throw fail(`不支持的定时类型：${kind || '(空)'}`);
}

function formatDurationSeconds(seconds, isZh = false) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec % 86400 === 0) return isZh ? `${sec / 86400} 天` : `${sec / 86400}d`;
  if (sec % 3600 === 0) return isZh ? `${sec / 3600} 小时` : `${sec / 3600}h`;
  if (sec % 60 === 0) return isZh ? `${sec / 60} 分钟` : `${sec / 60}m`;
  return isZh ? `${sec} 秒` : `${sec}s`;
}

export function formatTiming(entry, locale = 'en') {
  if (!entry || typeof entry !== 'object') return '';
  const isZh = typeof locale === 'string' && /^zh\b/i.test(locale.trim());
  const kind = entry.kind || '';

  if (kind === 'daily') {
    const time = String(entry.time ?? entry.daily?.time ?? '').slice(0, 5);
    const tz = entry.timeZone ?? entry.daily?.time_zone ?? '';
    const prefix = isZh ? '每天' : 'Daily';
    return [time ? `${prefix} ${time}` : prefix, tz].filter(Boolean).join(' · ');
  }

  if (kind === 'weekly') {
    const time = String(entry.time ?? entry.weekly?.time ?? '').slice(0, 5);
    const tz = entry.timeZone ?? entry.weekly?.time_zone ?? '';
    const map = isZh ? WEEKDAY_LABELS_ZH : WEEKDAY_LABELS;
    const days = (entry.weekdays ?? entry.weekly?.weekdays ?? [])
      .map((d) => map[d] || String(d))
      .join(isZh ? '、' : ',');
    const head = [isZh ? '每周' : 'Weekly', days, time].filter(Boolean).join(' ');
    return [head, tz].filter(Boolean).join(' · ');
  }

  if (kind === 'every') {
    const secs = entry.everySeconds ?? entry.every_seconds;
    const dur = formatDurationSeconds(secs, isZh);
    if (isZh) return dur ? `每 ${dur}` : '固定间隔';
    return dur ? `Every ${dur}` : 'Every';
  }

  if (kind === 'cron') {
    const expr = entry.expression ?? entry.cron?.expression ?? '';
    const tz = entry.timeZone ?? entry.cron?.time_zone ?? '';
    return [expr ? `Cron ${expr}` : 'Cron', tz].filter(Boolean).join(' · ');
  }

  if (kind === 'at') {
    const atVal = entry.at;
    const prefix = isZh ? '定于' : 'At';
    if (atVal && typeof atVal === 'object' && atVal.date && atVal.time) {
      const tz = atVal.time_zone ?? atVal.timeZone ?? '';
      return [`${prefix} ${atVal.date} ${String(atVal.time).slice(0, 5)}`, tz].filter(Boolean).join(' · ');
    }
    const iso = (typeof atVal === 'string' && atVal) || entry.scheduledAt || entry.nextRunAt || '';
    return iso ? `${prefix} ${iso}` : prefix;
  }

  if (kind === 'after') {
    const secs = entry.afterSeconds ?? entry.after_seconds;
    const dur = formatDurationSeconds(secs, isZh);
    if (isZh) return dur ? `${dur}后` : '延迟触发';
    return dur ? `After ${dur}` : 'After';
  }

  if (kind === 'rrule') {
    const raw = typeof entry.rrule === 'string' ? entry.rrule.trim() : '';
    const prefix = isZh ? '重复规则' : 'RRULE';
    if (!raw) return prefix;
    const compact = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('; ');
    return `${prefix} ${compact}`;
  }

  return kind;
}

export function buildPlaybookScheduleRequest(
  playbookId,
  { timeZone = 'Asia/Shanghai', time, weekdays, cwd, topic, locale, masterSessionId, masterPreset } = {},
) {
  const playbook = PLAYBOOKS.find((p) => p.id === playbookId);
  if (!playbook) throw fail(`未知剧本：${playbookId}`, 404);

  const lang = normalizePlaybookLocale(locale);
  const tz = validateTimeZone(timeZone);
  const normalizedTime = normalizeTimeHHMMSS(time || playbook.defaultTime);
  const cleanTopic = typeof topic === 'string' ? topic.trim() : '';
  const cleanCwd = typeof cwd === 'string' ? cwd.trim() : '';

  let timing;
  if (Array.isArray(weekdays) && weekdays.length > 0) {
    const validDays = normalizeWeekdays(weekdays);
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

  const cwdParts = playbook.needsCwd && cleanCwd ? cleanCwd.split(/[/\\]+/).filter(Boolean) : [];
  const cwdSuffix = cwdParts.length > 0 ? cwdParts.slice(-2).join('/') : '';
  const suffix = cleanTopic || cwdSuffix;
  const baseTitle = lang === 'en' ? playbook.titleEn : playbook.title;
  const title = suffix ? `${baseTitle} · ${[...suffix].slice(0, 40).join('')}` : baseTitle;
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
    prompt: playbook.buildPrompt({ cwd: cleanCwd, topic: cleanTopic, locale: lang }),
    timing,
    target,
  };
}

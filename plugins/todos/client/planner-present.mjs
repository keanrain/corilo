// Display helpers never change the stored date, time zone, or edit snapshot.
import { strip } from './planner-record.mjs';
import { classifyTask } from '../task-service.mjs';

export const LIST_COLORS = [
  '#93caff',
  '#2f7d8c',
  '#4f7c58',
  '#c76d3a',
  '#b84a4a',
  '#7c5ca8',
  '#b58a2d',
];

export function plannerListColor(name) {
  let series = 0;
  for (const character of name) series = (series * 31 + character.codePointAt(0)) % 5;
  return `var(--forest-series-${series + 1})`;
}

export function resolveListColor(name, color = '') {
  if (color && typeof color === 'string' && color.trim()) return color.trim();
  return plannerListColor(name || '');
}

export function plannerDraftChanged(editor) {
  if (!editor) return false;
  const original = editor.item ? strip(editor.item) : editor.initial ?? {};
  const keys = new Set([...Object.keys(original), ...Object.keys(editor.value)]);
  return [...keys].some(key => JSON.stringify(original[key]) !== JSON.stringify(editor.value[key]));
}

export function closePropertyPanel(ui) {
  const panel = ui.panel;
  if (panel === 'dates') return { dateError: '', panel: '' };
  if (panel === 'list') return { listName: null, listError: '', panel: '' };
  return { panel: '' };
}

const formatters = new Map();
function format(language, options) {
  const key = JSON.stringify([language, options]);
  if (!formatters.has(key)) {
    const formatter = new Intl.DateTimeFormat(language, options);
    if (formatters.size >= 48) formatters.delete(formatters.keys().next().value);
    formatters.set(key, formatter);
  }
  return formatters.get(key);
}

export function plannerDateLabel(value, language, timeZone = 'UTC', now = new Date()) {
  if (!value) return '';
  try {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value);
    const date = new Date(day ? `${value}T12:00:00Z` : value);
    const displayZone = day ? 'UTC' : timeZone;
    const year = format('en', { year: 'numeric', timeZone: displayZone }).format(date);
    const currentYear = format('en', { year: 'numeric', timeZone }).format(now);
    return format(language, {
      month: 'short', day: 'numeric', ...(year !== currentYear ? { year: 'numeric' } : {}),
      ...(day ? {} : { hour: '2-digit', minute: '2-digit' }), timeZone: displayZone,
    }).format(date);
  } catch { return value; }
}

const ZH_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function plannerRelativeDateLabel(value, language = 'zh', timeZone = 'UTC', now = new Date()) {
  if (!value) return '';
  try {
    const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
    const targetIso = dayOnly
      ? value
      : format('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(new Date(value));
    const todayIso = format('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(now);
    const toUtcDay = (iso) => {
      const [y, m, d] = iso.split('-').map(Number);
      return Date.UTC(y, m - 1, d);
    };
    const targetUtc = toUtcDay(targetIso);
    const todayUtc = toUtcDay(todayIso);
    const delta = Math.round((targetUtc - todayUtc) / 86400000);
    const isZh = String(language).startsWith('zh');
    const timeSuffix = dayOnly ? '' : ' ' + format(language, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(new Date(value));

    if (delta === 0) return (isZh ? '今天' : 'Today') + timeSuffix;
    if (delta === 1) return (isZh ? '明天' : 'Tomorrow') + timeSuffix;
    if (delta === -1) return (isZh ? '昨天' : 'Yesterday') + timeSuffix;
    if (isZh && delta === 2) return '后天' + timeSuffix;
    if (isZh && delta === -2) return '前天' + timeSuffix;

    const mondayOf = (utcMs) => {
      const wd = new Date(utcMs).getUTCDay();
      return utcMs - ((wd === 0 ? 6 : wd - 1) * 86400000);
    };
    const weekDiff = Math.round((mondayOf(targetUtc) - mondayOf(todayUtc)) / (7 * 86400000));
    const wd = new Date(targetUtc).getUTCDay();
    if (weekDiff === 0) return (isZh ? `本${ZH_WEEKDAYS[wd]}` : EN_WEEKDAYS[wd]) + timeSuffix;
    if (weekDiff === 1) return (isZh ? `下${ZH_WEEKDAYS[wd]}` : `Next ${EN_WEEKDAYS[wd]}`) + timeSuffix;
    if (weekDiff === -1) return (isZh ? `上${ZH_WEEKDAYS[wd]}` : `Last ${EN_WEEKDAYS[wd]}`) + timeSuffix;

    return plannerDateLabel(value, language, timeZone, now);
  } catch { return plannerDateLabel(value, language, timeZone, now); }
}

export function plannerFutureGroupHeading(isoDate, language = 'zh', timeZone = 'UTC', now = new Date()) {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
  try {
    const todayIso = format('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(now);
    const [ty, tm, td] = isoDate.split('-').map(Number);
    const [cy, cm, cd] = todayIso.split('-').map(Number);
    const targetUtc = Date.UTC(ty, tm - 1, td);
    const todayUtc = Date.UTC(cy, cm - 1, cd);
    const delta = Math.round((targetUtc - todayUtc) / 86400000);
    const wd = new Date(targetUtc).getUTCDay();
    const sameYear = ty === cy;
    const isZh = String(language).startsWith('zh');
    if (isZh) {
      const datePart = sameYear ? `${tm}月${td}日` : `${ty}年${tm}月${td}日`;
      const prefix = delta === 1 ? '明天 · ' : delta === 2 ? '后天 · ' : '';
      return `${prefix}${datePart} ${ZH_WEEKDAYS[wd]}`;
    }
    const datePart = format('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      timeZone: 'UTC',
    }).format(new Date(targetUtc));
    const prefix = delta === 1 ? 'Tomorrow · ' : '';
    return `${prefix}${datePart}`;
  } catch {
    return isoDate;
  }
}

export function isTaskOverdue(task, timeZone = 'UTC', now = new Date()) {
  if (!task || task.status === 'done' || !task.startAt) return false;
  try {
    const nowIso = now instanceof Date ? now.toISOString() : String(now);
    return classifyTask(task, timeZone || 'UTC', nowIso).overdue;
  } catch {
    return false;
  }
}

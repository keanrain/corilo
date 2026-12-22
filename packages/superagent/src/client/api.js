/* Shared client API wrapper, event bus, and pure formatting helpers for @corilo/superagent. */

const NS_LISTENERS = new Set();

export function onMutated(listener) {
  NS_LISTENERS.add(listener);
  return () => NS_LISTENERS.delete(listener);
}

export function emitMutated(detail = {}) {
  for (const fn of NS_LISTENERS) {
    try { fn(detail); } catch {}
  }
}

function isChinese() {
  const language = activeClientLocale || globalThis.document?.documentElement?.lang || globalThis.navigator?.language;
  return /^zh/i.test(language || '');
}

// Keep the server's stable error code (including version conflicts) while
// avoiding raw service diagnostics and untranslated responses on English UI.
export function userError(error, method = '') {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (isChinese()) return message || '请求失败，请稍后重试。';
  if (message && !/\p{Script=Han}/u.test(message)) return message;
  switch (error?.code) {
    case 'superagent/400': return 'Check the supplied values and try again.';
    case 'superagent/403': return 'You do not have permission to perform this action.';
    case 'superagent/404': return 'This item is no longer available. Refresh and try again.';
    case 'superagent/409': return 'This item has changed. Refresh before trying again.';
    case 'superagent/413': return 'This item exceeds the size limit.';
    case 'superagent/429': return 'Too many requests. Wait a moment and try again.';
    default:
      if (method.startsWith('master/')) return 'Could not open Main chat. Check your connection and try again.';
      if (method.startsWith('schedules/')) return 'Schedule request failed. Check the schedule and try again.';
      return 'Request failed. Please try again.';
  }
}

export async function apiCall(method, body = {}, signal) {
  const res = await fetch(`api/corilo-superagent/${method}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      isChinese()
        ? `权限校验未通过（HTTP ${res.status}），请确认从宿主当前启动地址访问并刷新页面。`
        : `Authentication failed (HTTP ${res.status}). Open from the active host URL and reload.`,
    );
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.ok) {
    const error = new Error(userError(data?.error, method));
    error.code = data?.error?.code;
    throw error;
  }
  return data.value;
}

export function formatTokens(n) {
  const num = Number(n) || 0;
  if (num < 1000) return String(num);
  if (num < 1_000_000) return `${(num / 1000).toFixed(num >= 10_000 ? 0 : 1)}k`;
  return `${(num / 1_000_000).toFixed(2)}M`;
}

export function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  return `${(b / 1024).toFixed(1)} KB`;
}

let activeClientLocale = '';

export function normalizeLocaleTag(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim();
  if (!clean) return '';
  if (/^zh$/i.test(clean)) return 'zh-CN';
  if (/^en$/i.test(clean)) return 'en-US';
  return clean;
}

export function setClientLocale(raw) {
  activeClientLocale = normalizeLocaleTag(raw);
}

export function formatDateTime(iso, locale) {
  if (!iso) return '';
  try {
    const tag = normalizeLocaleTag(locale) || activeClientLocale || undefined;
    return new Date(iso).toLocaleString(tag);
  } catch {
    return iso;
  }
}

export function formatRelativeTime(iso, t, locale) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t('timeJustNow');
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return t('timeMinsAgo').replace('{n}', String(mins));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('timeHoursAgo').replace('{n}', String(hours));
  const days = Math.floor(hours / 24);
  if (days < 7) return t('timeDaysAgo').replace('{n}', String(days));
  return formatDateTime(iso, locale);
}

export function shortenPath(dir, workspaces = {}) {
  if (!dir) return '';
  for (const [alias, target] of Object.entries(workspaces || {})) {
    if (dir === target) return alias;
    if (dir.startsWith(`${target}/`)) return `${alias}/${dir.slice(target.length + 1)}`;
  }
  const parts = dir.split('/').filter(Boolean);
  if (parts.length <= 2) return dir;
  return `…/${parts.slice(-2).join('/')}`;
}

export function statusMeta(status, t) {
  switch (status) {
    case 'queued': return { label: t('statusQueued'), tone: 'neutral' };
    case 'running': return { label: t('statusRunning'), tone: 'accent' };
    case 'waiting_human': return { label: t('statusWaiting'), tone: 'warn' };
    case 'done': return { label: t('statusDone'), tone: 'accent' };
    case 'failed': return { label: t('statusFailed'), tone: 'danger' };
    case 'cancelled': return { label: t('statusCancelled'), tone: 'muted' };
    default: return { label: status, tone: 'neutral' };
  }
}

export function roleMeta(role, t) {
  switch (role) {
    case 'researcher':
    case 'reviewer':
      return { label: t('roleResearcher'), short: t('roleResearcherShort'), tone: 'neutral' };
    default:
      return { label: t('roleWorker'), short: t('roleWorkerShort'), tone: 'neutral' };
  }
}

const WEEKDAY_NAMES_ZH = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
const WEEKDAY_NAMES_EN = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' };

export function formatScheduleCadence(sc, t, isZh = true) {
  const hhmm = sc.time ? sc.time.slice(0, 5) : '';
  const tz = sc.timeZone ? ` · ${sc.timeZone}` : '';
  if (sc.kind === 'daily' && hhmm) {
    return `${t('cadenceDaily')} ${hhmm}${tz}`;
  }
  if (sc.kind === 'weekly' && hhmm) {
    const map = isZh ? WEEKDAY_NAMES_ZH : WEEKDAY_NAMES_EN;
    const days = (sc.weekdays || []).map((d) => map[d] || String(d)).join(isZh ? '、' : ', ');
    return `${days || t('cadenceWeekly')} ${hhmm}${tz}`;
  }
  if (sc.kind === 'every' && sc.everySeconds) {
    if (sc.everySeconds % 3600 === 0) {
      return t('cadenceEveryHours').replace('{n}', String(sc.everySeconds / 3600));
    }
    if (sc.everySeconds % 60 === 0) {
      return t('cadenceEveryMins').replace('{n}', String(sc.everySeconds / 60));
    }
    return t('cadenceEverySecs').replace('{n}', String(sc.everySeconds));
  }
  if (sc.kind === 'cron' && sc.expression) {
    return `cron: ${sc.expression}${tz}`;
  }
  if (sc.kind === 'at') {
    return `${t('cadenceAt')} ${formatDateTime(sc.nextRunAt || sc.scheduledAt || '')}`;
  }
  if (sc.kind === 'after' && sc.afterSeconds) {
    const mins = Math.round(sc.afterSeconds / 60);
    return mins >= 1
      ? t('cadenceAfterMins').replace('{n}', String(mins))
      : t('cadenceAfterSecs').replace('{n}', String(sc.afterSeconds));
  }
  if (sc.kind === 'rrule') {
    return sc.timingLabel || `RRULE: ${sc.rrule || ''}`;
  }
  return sc.timingLabel || sc.kind || '';
}

export const notifyMutated = emitMutated;

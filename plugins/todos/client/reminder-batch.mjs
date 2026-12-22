import { uiText } from './i18n.mjs';
import { PLANNER_READ_TIMEOUT_MS } from './planner-api.mjs';

export const OPEN_REMINDERS = Symbol('open reminders');

export function readNotificationPermission() {
  try {
    return window.Notification?.permission ?? 'unsupported';
  } catch {
    return 'unsupported';
  }
}

// Claims persist each reminder on the server. Only the transient alerts are grouped,
// across all pages in this poll, including pages claimed before a later failure.
export async function claimReminderBatch(call, { active, remember, open, toast, onError }) {
  let first;
  let count = 0;
  try {
    while (active()) {
      const page = await call('reminders/claim', {}, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS));
      for (const item of page?.items ?? []) {
        if (!item?.source) continue;
        first ??= item;
        count++;
        remember?.(item.source);
      }
      if (!page?.hasMore) break;
    }
  } catch (error) {
    if (active()) onError?.(error);
  }
  if (!first || !active()) return false;
  const title = count === 1 ? first.source.title : uiText('{count} 条待办提醒已到期', { count });
  const run = () => open(count === 1 ? first.source.id : OPEN_REMINDERS);
  if (readNotificationPermission() === 'granted') {
    try {
      const notification = new window.Notification(title, {
        tag: first.id,
        body: uiText('打开待办查看提醒'),
      });
      notification.onclick = () => {
        try { window.focus(); } catch {}
        if (active()) void run().catch(() => {});
      };
    } catch {
      // Some browsers expose Notification but disallow construction in a tab.
    }
  }
  toast(title, run);
  return true;
}

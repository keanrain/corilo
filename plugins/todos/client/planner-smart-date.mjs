import { Temporal } from './planner-dates.mjs';

const ZH_WEEKDAY = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

function nextWeekday(today, targetDow, forceNextWeek) {
  const currentDow = today.dayOfWeek; // 1 = Mon .. 7 = Sun
  if (forceNextWeek) {
    const daysToNextMon = 8 - currentDow;
    return today.add({ days: daysToNextMon + (targetDow - 1) });
  }
  const delta = (targetDow - currentDow + 7) % 7;
  return today.add({ days: delta });
}

function buildReminderInstant(date, hour, minute, zone) {
  try {
    const h = Number(hour);
    const m = Number(minute);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    const plainTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    return date.toZonedDateTime({ timeZone: zone, plainTime }).toInstant().toString();
  } catch {
    return null;
  }
}

export function parseSmartDate(raw, zone = 'UTC', now = null) {
  const input = String(raw || '');
  if (!input.trim()) return null;

  let today;
  try {
    today = now
      ? Temporal.Instant.from(now instanceof Date ? now.toISOString() : now).toZonedDateTimeISO(zone).toPlainDate()
      : Temporal.Now.plainDateISO(zone);
  } catch {
    return null;
  }

  let date = null;
  let match = null;

  // Match relative Chinese/English date keywords or M月D日/号.
  // Chinese keywords allow direct CJK continuation (e.g. "明天买咖啡"),
  // while English keywords keep whitespace/digit boundaries to avoid partial-word matches.
  const patterns = [
    { re: /(?:^|\s)(今天|今日)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today },
    { re: /(?:^|\s)(today)(?=\s|$|\d)/i, resolve: () => today },
    { re: /(?:^|\s)(明天|明日)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 1 }) },
    { re: /(?:^|\s)(tomorrow)(?=\s|$|\d)/i, resolve: () => today.add({ days: 1 }) },
    { re: /(?:^|\s)(后天)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 2 }) },
    { re: /(?:^|\s)(大后天)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 3 }) },
    {
      re: /(?:^|\s)(下(?:周|星期)([一二三四五六日天]))(?=\s|$|\d|[\u4e00-\u9fff])/,
      resolve: (m) => nextWeekday(today, ZH_WEEKDAY[m[2]], true),
    },
    {
      re: /(?:^|\s)((?:本)?(?:周|星期)([一二三四五六日天]))(?=\s|$|\d|[\u4e00-\u9fff])/,
      resolve: (m) => nextWeekday(today, ZH_WEEKDAY[m[2]], false),
    },
    {
      re: /(?:^|\s)((\d{1,2})月(\d{1,2})(?:[日号](?=\s|$|\d|[\u4e00-\u9fff])|(?=\s|$)))/,
      resolve: (m) => {
        const month = Number(m[2]);
        const day = Number(m[3]);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        try {
          let candidate = Temporal.PlainDate.from({ year: today.year, month, day }, { overflow: 'reject' });
          if (Temporal.PlainDate.compare(candidate, today) < 0) {
            candidate = Temporal.PlainDate.from({ year: today.year + 1, month, day }, { overflow: 'reject' });
          }
          return candidate;
        } catch {
          return null;
        }
      },
    },
  ];

  for (const p of patterns) {
    const m = input.match(p.re);
    if (m) {
      const resolved = p.resolve(m);
      if (resolved) {
        date = resolved;
        match = m;
        break;
      }
    }
  }

  if (!date || !match) return null;

  let matchedText = match[1];
  let startIdx = match.index + match[0].indexOf(match[1]);
  let endIdx = startIdx + match[1].length;
  let reminderAt = null;

  // Check if immediately followed by HH:MM (or full-width HH：MM) time
  const after = input.slice(endIdx);
  const timeMatch = after.match(/^\s*(\d{1,2})[:：](\d{2})(?=\s|$|[\u4e00-\u9fff])/);
  if (timeMatch) {
    const instant = buildReminderInstant(date, timeMatch[1], timeMatch[2], zone);
    if (instant) {
      reminderAt = instant;
      matchedText += timeMatch[0];
      endIdx += timeMatch[0].length;
    }
  }

  const stripped = (input.slice(0, startIdx) + ' ' + input.slice(endIdx)).replace(/\s+/g, ' ').trim();
  if (!stripped) return null;

  return {
    matchedText: matchedText.trim(),
    cleanTitle: stripped,
    plannedDate: date.toString(),
    reminderAt,
  };
}

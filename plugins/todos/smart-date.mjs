import { Temporal } from './date-values.mjs';

const ZH_WEEKDAY = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
const EN_WEEKDAY = {
  mon: 1, monday: 1,
  tue: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
  sun: 7, sunday: 7,
};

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
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    const plainTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    return date.toZonedDateTime({ timeZone: zone, plainTime }).toInstant().toString();
  } catch {
    return null;
  }
}

function to24Hour12h(hourStr, meridiem) {
  const h = Number(hourStr);
  if (!Number.isInteger(h) || h < 1 || h > 12) return null;
  const mer = String(meridiem || '').toLowerCase();
  if (mer === 'am') return h === 12 ? 0 : h;
  if (mer === 'pm') return h === 12 ? 12 : h + 12;
  return null;
}

function applyChinesePeriod(hourStr, period) {
  const h = Number(hourStr);
  if (!Number.isInteger(h) || h < 0 || h > 23) return null;
  if (!period) return h;
  if (period === '上午' || period === '早上' || period === '早晨' || period === '清晨' || period === 'morning') {
    if (h > 12) return null;
    return h;
  }
  if (period === '中午') {
    if (h >= 1 && h <= 3) return h + 12;
    if (h >= 11 && h <= 14) return h;
    return null;
  }
  if (period === '下午' || period === '傍晚' || period === '晚上' || period === 'evening') {
    if (h >= 1 && h <= 11) return h + 12;
    if (h >= 12 && h <= 23) return h;
    return null;
  }
  return h;
}

export function parseSmartDate(raw, zoneOrOptions = 'UTC', now = null) {
  const input = String(raw || '');
  if (!input.trim()) return null;

  let zone = 'UTC';
  let effectiveNow = now;
  if (zoneOrOptions && typeof zoneOrOptions === 'object') {
    zone = zoneOrOptions.timeZone || 'UTC';
    effectiveNow = zoneOrOptions.now ?? now;
  } else if (typeof zoneOrOptions === 'string' && zoneOrOptions) {
    zone = zoneOrOptions;
  }

  let today;
  try {
    today = effectiveNow
      ? Temporal.Instant.from(effectiveNow instanceof Date ? effectiveNow.toISOString() : effectiveNow)
          .toZonedDateTimeISO(zone)
          .toPlainDate()
      : Temporal.Now.plainDateISO(zone);
  } catch {
    return null;
  }

  let date = null;
  let match = null;
  let defaultReminder = null;
  let defaultPeriod = null;

  // Match relative Chinese/English date keywords or M月D日/号.
  // Chinese keywords allow direct CJK continuation (e.g. "明天买咖啡"),
  // while English keywords keep whitespace/digit boundaries to avoid partial-word matches.
  const patterns = [
    { re: /(?:^|\s)(今晚)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today, defaultTime: { h: 19, m: 0 }, defaultPeriod: 'evening' },
    { re: /(?:^|\s)(明早)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 1 }), defaultTime: { h: 9, m: 0 }, defaultPeriod: 'morning' },
    { re: /(?:^|\s)(明晚)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 1 }), defaultTime: { h: 19, m: 0 }, defaultPeriod: 'evening' },
    { re: /(?:^|\s)(今天|今日)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today },
    { re: /(?:^|\s)(today)(?=\s|$|\d)/i, resolve: () => today },
    { re: /(?:^|\s)(明天|明日)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 1 }) },
    { re: /(?:^|\s)(tomorrow)(?=\s|$|\d)/i, resolve: () => today.add({ days: 1 }) },
    { re: /(?:^|\s)(后天)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 2 }) },
    { re: /(?:^|\s)(大后天)(?=\s|$|\d|[\u4e00-\u9fff])/, resolve: () => today.add({ days: 3 }) },
    {
      re: /(?:^|\s)(in\s+(\d{1,2})\s+days?)(?=\s|$|\d)/i,
      resolve: (m) => {
        const n = Number(m[2]);
        return n >= 1 && n <= 90 ? today.add({ days: n }) : null;
      },
    },
    {
      re: /(?:^|\s)(next\s+(monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun))(?=\s|$|\d)/i,
      resolve: (m) => nextWeekday(today, EN_WEEKDAY[m[2].toLowerCase()], true),
    },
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
        defaultReminder = p.defaultTime ?? null;
        defaultPeriod = p.defaultPeriod ?? null;
        break;
      }
    }
  }

  if (!date || !match) return null;

  let matchedText = match[1];
  const startIdx = match.index + match[0].indexOf(match[1]);
  let endIdx = startIdx + match[1].length;
  let reminderAt = null;
  let timeRange = null;

  const after = input.slice(endIdx);

  // 1. 24h time range: HH:MM-HH:MM (supports full-width colons and various dashes)
  const rangeMatch = after.match(/^\s*(\d{1,2})[:：](\d{2})\s*[-–—~～]\s*(\d{1,2})[:：](\d{2})(?=\s|$|[\u4e00-\u9fff])/);
  if (rangeMatch) {
    const startAt = buildReminderInstant(date, rangeMatch[1], rangeMatch[2], zone);
    const endAt = buildReminderInstant(date, rangeMatch[3], rangeMatch[4], zone);
    if (startAt && endAt && Temporal.Instant.compare(endAt, startAt) > 0) {
      timeRange = { startAt, endAt };
      matchedText += rangeMatch[0];
      endIdx += rangeMatch[0].length;
    }
  }

  // 2. English 12h time range: 3pm-4:30pm
  if (!timeRange) {
    const range12hMatch = after.match(
      /^\s*(\d{1,2})(?:[:：](\d{2}))?\s*(am|pm)\s*[-–—~～]\s*(\d{1,2})(?:[:：](\d{2}))?\s*(am|pm)(?=\s|$|[\u4e00-\u9fff])/i,
    );
    if (range12hMatch) {
      const h1 = to24Hour12h(range12hMatch[1], range12hMatch[3]);
      const m1 = range12hMatch[2] ? Number(range12hMatch[2]) : 0;
      const h2 = to24Hour12h(range12hMatch[4], range12hMatch[6]);
      const m2 = range12hMatch[5] ? Number(range12hMatch[5]) : 0;
      if (h1 !== null && h2 !== null) {
        const startAt = buildReminderInstant(date, h1, m1, zone);
        const endAt = buildReminderInstant(date, h2, m2, zone);
        if (startAt && endAt && Temporal.Instant.compare(endAt, startAt) > 0) {
          timeRange = { startAt, endAt };
          matchedText += range12hMatch[0];
          endIdx += range12hMatch[0].length;
        }
      }
    }
  }

  if (!timeRange) {
    // 3. English 12h single time: 3pm, 9:30am, 12:15 PM
    const time12hMatch = after.match(/^\s*(\d{1,2})(?:[:：](\d{2}))?\s*(am|pm)(?=\s|$|[\u4e00-\u9fff])/i);
    // 4. Chinese period + HH:MM: 下午3:30, 上午9：00
    const zhColonMatch = !time12hMatch
      ? after.match(/^\s*(上午|早上|早晨|清晨|中午|下午|傍晚|晚上)\s*(\d{1,2})[:：](\d{2})(?=\s|$|[\u4e00-\u9fff])/)
      : null;
    // 5. Colloquial Chinese time: (上午/早上/中午/下午/晚上)? X点(半|XX分|XX)
    const zhColloquialMatch = !time12hMatch && !zhColonMatch
      ? after.match(
          /^\s*(上午|早上|早晨|清晨|中午|下午|傍晚|晚上)?\s*(\d{1,2})\s*[点點](?:(半)|(\d{1,2})分|(\d{2})(?=\s|$|[\u4e00-\u9fff]))?(?=\s|$|[\u4e00-\u9fff])/,
        )
      : null;
    // 6. Plain 24h HH:MM (or full-width HH：MM)
    const timeMatch = !time12hMatch && !zhColonMatch && !zhColloquialMatch
      ? after.match(/^\s*(\d{1,2})[:：](\d{2})(?=\s|$|[\u4e00-\u9fff])/)
      : null;

    let consumed = null;
    if (time12hMatch) {
      const h = to24Hour12h(time12hMatch[1], time12hMatch[3]);
      const m = time12hMatch[2] ? Number(time12hMatch[2]) : 0;
      const instant = h !== null ? buildReminderInstant(date, h, m, zone) : null;
      if (instant) {
        reminderAt = instant;
        consumed = time12hMatch[0];
      }
    } else if (zhColonMatch) {
      const h = applyChinesePeriod(zhColonMatch[2], zhColonMatch[1]);
      const m = Number(zhColonMatch[3]);
      const instant = h !== null ? buildReminderInstant(date, h, m, zone) : null;
      if (instant) {
        reminderAt = instant;
        consumed = zhColonMatch[0];
      }
    } else if (zhColloquialMatch) {
      const effectivePeriod = zhColloquialMatch[1] || defaultPeriod;
      const h = applyChinesePeriod(zhColloquialMatch[2], effectivePeriod);
      const m = zhColloquialMatch[3]
        ? 30
        : zhColloquialMatch[4] !== undefined
          ? Number(zhColloquialMatch[4])
          : zhColloquialMatch[5] !== undefined
            ? Number(zhColloquialMatch[5])
            : 0;
      const instant = h !== null ? buildReminderInstant(date, h, m, zone) : null;
      if (instant) {
        reminderAt = instant;
        consumed = zhColloquialMatch[0];
      }
    } else if (timeMatch) {
      const h = defaultPeriod ? applyChinesePeriod(timeMatch[1], defaultPeriod) : Number(timeMatch[1]);
      const m = Number(timeMatch[2]);
      const instant = h !== null ? buildReminderInstant(date, h, m, zone) : null;
      if (instant) {
        reminderAt = instant;
        consumed = timeMatch[0];
      }
    }

    if (consumed) {
      matchedText += consumed;
      endIdx += consumed.length;
    } else if (defaultReminder) {
      reminderAt = buildReminderInstant(date, defaultReminder.h, defaultReminder.m, zone);
    }
  }

  const stripped = (input.slice(0, startIdx) + ' ' + input.slice(endIdx)).replace(/\s+/g, ' ').trim();
  if (!stripped) return null;

  const plannedDate = date.toString();
  const result = {
    matchedText: matchedText.trim(),
    cleanTitle: stripped,
    plannedDate,
    reminderAt,
  };
  if (timeRange) result.timeRange = timeRange;

  Object.defineProperties(result, {
    startAt: {
      value: timeRange ? timeRange.startAt : plannedDate,
      enumerable: false,
    },
    endAt: {
      value: timeRange ? timeRange.endAt : null,
      enumerable: false,
    },
    allDay: {
      value: !timeRange,
      enumerable: false,
    },
  });

  return result;
}

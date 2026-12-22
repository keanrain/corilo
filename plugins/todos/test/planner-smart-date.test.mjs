import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSmartDate, smartTaskPatch } from '../client/planner-smart-date.mjs';

const NOW = '2026-11-30T02:00:00Z'; // 2026-11-30 10:00 Monday in Asia/Shanghai
const ZONE = 'Asia/Shanghai';

test('quick and compact creation use the same parsed title and schedule', () => {
  const patch = title => smartTaskPatch(parseSmartDate(title, ZONE, NOW));
  assert.equal(patch('买咖啡'), null);
  assert.deepEqual(patch('明天 买咖啡'), { title: '买咖啡', startAt: '2026-12-01', endAt: null, allDay: true });
  assert.deepEqual(patch('tomorrow 3pm-4:30pm workshop'), {
    title: 'workshop', startAt: '2026-12-01T07:00:00Z', endAt: '2026-12-01T08:30:00Z', allDay: false, reminderAt: null,
  });
  assert.equal(patch('明天下午3点 开会').reminderAt, '2026-12-01T07:00:00Z');
});

test('parseSmartDate extracts relative Chinese and English date keywords and strips them cleanly', () => {
  assert.deepEqual(parseSmartDate('明天 买咖啡', ZONE, NOW), {
    matchedText: '明天',
    cleanTitle: '买咖啡',
    plannedDate: '2026-12-01',
    reminderAt: null,
  });
  assert.deepEqual(parseSmartDate('明天买咖啡', ZONE, NOW), {
    matchedText: '明天',
    cleanTitle: '买咖啡',
    plannedDate: '2026-12-01',
    reminderAt: null,
  });
  assert.deepEqual(parseSmartDate('整理周报 后天', ZONE, NOW), {
    matchedText: '后天',
    cleanTitle: '整理周报',
    plannedDate: '2026-12-02',
    reminderAt: null,
  });
  assert.deepEqual(parseSmartDate('today Review PR', ZONE, NOW), {
    matchedText: 'today',
    cleanTitle: 'Review PR',
    plannedDate: '2026-11-30',
    reminderAt: null,
  });
  // English keyword must not match inside another word
  assert.equal(parseSmartDate('todayish notes', ZONE, NOW), null);
});

test('parseSmartDate resolves weekdays, explicit month/day, year rollover, and optional HH:MM reminder', () => {
  const nextWed = parseSmartDate('下周三 牙科复诊', ZONE, NOW);
  assert.equal(nextWed.plannedDate, '2026-12-09');
  assert.equal(nextWed.cleanTitle, '牙科复诊');

  const fri = parseSmartDate('周五交方案', ZONE, NOW);
  assert.equal(fri.plannedDate, '2026-12-04');
  assert.equal(fri.cleanTitle, '交方案');

  // Sunday resolving next Monday
  const sundayNow = '2026-12-06T02:00:00Z'; // 2026-12-06 Sunday in Asia/Shanghai
  const nextMon = parseSmartDate('下周一 站会', ZONE, sundayNow);
  assert.equal(nextMon.plannedDate, '2026-12-07');

  const timed = parseSmartDate('明天 18:00 健身', ZONE, NOW);
  assert.equal(timed.plannedDate, '2026-12-01');
  assert.equal(timed.cleanTitle, '健身');
  assert.equal(timed.reminderAt, '2026-12-01T10:00:00Z');

  // Full-width colon time
  const fullWidthTimed = parseSmartDate('明天18：30健身', ZONE, NOW);
  assert.equal(fullWidthTimed.plannedDate, '2026-12-01');
  assert.equal(fullWidthTimed.cleanTitle, '健身');
  assert.equal(fullWidthTimed.reminderAt, '2026-12-01T10:30:00Z');

  const md = parseSmartDate('12月15日年终总结', ZONE, NOW);
  assert.equal(md.plannedDate, '2026-12-15');
  assert.equal(md.cleanTitle, '年终总结');

  // Past month/day rolls over to next year
  const rollover = parseSmartDate('1月5日 年度规划', ZONE, NOW);
  assert.equal(rollover.plannedDate, '2027-01-05');
  assert.equal(rollover.cleanTitle, '年度规划');
});

test('parseSmartDate rejects invalid calendar dates, invalid times, date-only input, and plain text', () => {
  assert.equal(parseSmartDate('2月30日 开会', ZONE, NOW), null);
  assert.equal(parseSmartDate('明天', ZONE, NOW), null);
  assert.equal(parseSmartDate('读完第 7 章', ZONE, NOW), null);

  // Invalid time is not consumed as reminder
  const badTime = parseSmartDate('明天 25:99 健身', ZONE, NOW);
  assert.equal(badTime.plannedDate, '2026-12-01');
  assert.equal(badTime.reminderAt, null);
  assert.equal(badTime.cleanTitle, '25:99 健身');
});

test('parseSmartDate supports time-of-day keywords, English relative dates, and time ranges', () => {
  assert.deepEqual(parseSmartDate('今晚 健身', ZONE, NOW), {
    matchedText: '今晚',
    cleanTitle: '健身',
    plannedDate: '2026-11-30',
    reminderAt: '2026-11-30T11:00:00Z',
  });
  assert.deepEqual(parseSmartDate('明早 买早餐', ZONE, NOW), {
    matchedText: '明早',
    cleanTitle: '买早餐',
    plannedDate: '2026-12-01',
    reminderAt: '2026-12-01T01:00:00Z',
  });
  assert.deepEqual(parseSmartDate('明晚 复盘', ZONE, NOW), {
    matchedText: '明晚',
    cleanTitle: '复盘',
    plannedDate: '2026-12-01',
    reminderAt: '2026-12-01T11:00:00Z',
  });

  assert.deepEqual(parseSmartDate('明天 14:00-15:30 产品评审', ZONE, NOW), {
    matchedText: '明天 14:00-15:30',
    cleanTitle: '产品评审',
    plannedDate: '2026-12-01',
    reminderAt: null,
    timeRange: {
      startAt: '2026-12-01T06:00:00Z',
      endAt: '2026-12-01T07:30:00Z',
    },
  });

  assert.deepEqual(parseSmartDate('今天9：30~11：00写方案', ZONE, NOW), {
    matchedText: '今天9：30~11：00',
    cleanTitle: '写方案',
    plannedDate: '2026-11-30',
    reminderAt: null,
    timeRange: {
      startAt: '2026-11-30T01:30:00Z',
      endAt: '2026-11-30T03:00:00Z',
    },
  });

  assert.deepEqual(parseSmartDate('in 3 days Submit report', ZONE, NOW), {
    matchedText: 'in 3 days',
    cleanTitle: 'Submit report',
    plannedDate: '2026-12-03',
    reminderAt: null,
  });

  assert.deepEqual(parseSmartDate('next friday Team sync', ZONE, NOW), {
    matchedText: 'next friday',
    cleanTitle: 'Team sync',
    plannedDate: '2026-12-11',
    reminderAt: null,
  });
});

test('parseSmartDate supports colloquial Chinese times, English 12h times, options object, and task schedule fields', async () => {
  const { parseSmartDate: hostParse } = await import('../smart-date.mjs');
  assert.equal(hostParse, parseSmartDate);

  // Colloquial Chinese times
  const zhPm = parseSmartDate('明天下午3点 开会', ZONE, NOW);
  assert.equal(zhPm.cleanTitle, '开会');
  assert.equal(zhPm.matchedText, '明天下午3点');
  assert.equal(zhPm.plannedDate, '2026-12-01');
  assert.equal(zhPm.reminderAt, '2026-12-01T07:00:00Z'); // 15:00 Asia/Shanghai
  assert.equal(zhPm.startAt, '2026-12-01');
  assert.equal(zhPm.endAt, null);
  assert.equal(zhPm.allDay, true);

  const zhEveningHalf = parseSmartDate('今晚8点半 买牛奶', ZONE, NOW);
  assert.equal(zhEveningHalf.cleanTitle, '买牛奶');
  assert.equal(zhEveningHalf.matchedText, '今晚8点半');
  assert.equal(zhEveningHalf.plannedDate, '2026-11-30');
  assert.equal(zhEveningHalf.reminderAt, '2026-11-30T12:30:00Z'); // 20:30 Asia/Shanghai

  const zhMorningMin = parseSmartDate('明天上午9点15分 体检', ZONE, NOW);
  assert.equal(zhMorningMin.cleanTitle, '体检');
  assert.equal(zhMorningMin.plannedDate, '2026-12-01');
  assert.equal(zhMorningMin.reminderAt, '2026-12-01T01:15:00Z'); // 09:15 Asia/Shanghai

  const zhNoon = parseSmartDate('明天中午12点 聚餐', ZONE, NOW);
  assert.equal(zhNoon.cleanTitle, '聚餐');
  assert.equal(zhNoon.reminderAt, '2026-12-01T04:00:00Z'); // 12:00 Asia/Shanghai

  const zhTomorrowMorning = parseSmartDate('明早8点半 跑步', ZONE, NOW);
  assert.equal(zhTomorrowMorning.cleanTitle, '跑步');
  assert.equal(zhTomorrowMorning.reminderAt, '2026-12-01T00:30:00Z'); // 08:30 Asia/Shanghai

  // Trailing digit separated by space must NOT be consumed as minutes
  const zhSpaceDigit = parseSmartDate('明天下午3点 5个任务', ZONE, NOW);
  assert.equal(zhSpaceDigit.cleanTitle, '5个任务');
  assert.equal(zhSpaceDigit.reminderAt, '2026-12-01T07:00:00Z');

  // English 12h times
  const enPm = parseSmartDate('tomorrow 3pm dentist', ZONE, NOW);
  assert.equal(enPm.cleanTitle, 'dentist');
  assert.equal(enPm.matchedText, 'tomorrow 3pm');
  assert.equal(enPm.plannedDate, '2026-12-01');
  assert.equal(enPm.reminderAt, '2026-12-01T07:00:00Z');

  const enAmMin = parseSmartDate('today 9:30am standup', ZONE, NOW);
  assert.equal(enAmMin.cleanTitle, 'standup');
  assert.equal(enAmMin.matchedText, 'today 9:30am');
  assert.equal(enAmMin.plannedDate, '2026-11-30');
  assert.equal(enAmMin.reminderAt, '2026-11-30T01:30:00Z');

  const enPmMin = parseSmartDate('tomorrow 3:30pm design review', ZONE, NOW);
  assert.equal(enPmMin.cleanTitle, 'design review');
  assert.equal(enPmMin.matchedText, 'tomorrow 3:30pm');
  assert.equal(enPmMin.reminderAt, '2026-12-01T07:30:00Z');

  const en12pm = parseSmartDate('today 12pm lunch', ZONE, NOW);
  assert.equal(en12pm.reminderAt, '2026-11-30T04:00:00Z');

  const en12am = parseSmartDate('tomorrow 12am deploy', ZONE, NOW);
  assert.equal(en12am.reminderAt, '2026-11-30T16:00:00Z'); // 00:00 Asia/Shanghai on Dec 1

  const en12hRange = parseSmartDate('tomorrow 3pm-4:30pm workshop', ZONE, NOW);
  assert.equal(en12hRange.cleanTitle, 'workshop');
  assert.equal(en12hRange.allDay, false);
  assert.equal(en12hRange.startAt, '2026-12-01T07:00:00Z');
  assert.equal(en12hRange.endAt, '2026-12-01T08:30:00Z');
  assert.equal(en12hRange.reminderAt, null);

  // Invalid 12h hour is not consumed
  const bad12h = parseSmartDate('tomorrow 13pm meeting', ZONE, NOW);
  assert.equal(bad12h.cleanTitle, '13pm meeting');
  assert.equal(bad12h.reminderAt, null);

  // Options object signature { timeZone, now }
  const withOpts = parseSmartDate('明天下午3点 开会', { timeZone: ZONE, now: NOW });
  assert.equal(withOpts.cleanTitle, '开会');
  assert.equal(withOpts.startAt, '2026-12-01');
  assert.equal(withOpts.endAt, null);
  assert.equal(withOpts.allDay, true);
  assert.equal(withOpts.reminderAt, '2026-12-01T07:00:00Z');
});


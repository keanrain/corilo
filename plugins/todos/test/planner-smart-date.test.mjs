import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSmartDate } from '../client/planner-smart-date.mjs';

const NOW = '2026-11-30T02:00:00Z'; // 2026-11-30 10:00 Monday in Asia/Shanghai
const ZONE = 'Asia/Shanghai';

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

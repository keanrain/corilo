import {
  date,
  dayAt,
  dayStart,
  Temporal,
  fail,
  instant,
} from "./date-values.mjs";

export function fields(value, allowed) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw fail("请求含有不支持的字段");
}

export function text(value, max, required = false) {
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    value.includes("\0") ||
    [...value].length > max ||
    (required && !value.trim())
  )
    throw fail("文字为空或超出长度限制");
  return required ? value.trim() : value;
}

export function taskValue(value) {
  fields(value, [
    "title",
    "body",
    "status",
    "priority",
    "listId",
    "startAt",
    "endAt",
    "allDay",
    "reminderAt",
    "sortOrder",
    "deletedAt",
  ]);
  const {
    title,
    body = "",
    status = "open",
    priority = "normal",
    listId = null,
    startAt = null,
    endAt = null,
    allDay = true,
    reminderAt = null,
    sortOrder = 0,
    deletedAt = null,
  } = value;
  if (
    !["open", "done"].includes(status) ||
    !["normal", "high", "urgent"].includes(priority)
  )
    throw fail("状态或优先级无效");
  if (typeof allDay !== "boolean") throw fail("全天标记无效");
  if (listId !== null && (typeof listId !== "string" || !listId.trim()))
    throw fail("清单标识无效");
  if (!Number.isSafeInteger(sortOrder)) throw fail("排序值无效");

  let cleanStart = null;
  let cleanEnd = null;
  if (startAt !== null) {
    cleanStart = allDay ? date(startAt) : instant(startAt);
    if (endAt !== null) {
      cleanEnd = allDay ? date(endAt) : instant(endAt);
      const valid = allDay
        ? cleanEnd > cleanStart
        : Temporal.Instant.compare(cleanEnd, cleanStart) > 0;
      if (!valid) throw fail("结束时间必须晚于开始时间");
    }
  } else if (endAt !== null) {
    throw fail("缺少开始时间");
  }

  return {
    title: text(title, 200, true),
    body: text(body, 20000),
    status,
    priority,
    listId,
    startAt: cleanStart,
    endAt: cleanEnd,
    allDay,
    reminderAt: reminderAt === null ? null : instant(reminderAt),
    sortOrder,
    deletedAt: deletedAt === null ? null : instant(deletedAt),
  };
}

export function taskClock(timeZone, now) {
  const today = dayAt(now, timeZone);
  const tomorrow = Temporal.PlainDate.from(today).add({ days: 1 }).toString();
  const startOfToday = dayStart(today, timeZone);
  const startOfTomorrow = dayStart(tomorrow, timeZone);
  return { today, tomorrow, startOfToday, startOfTomorrow };
}

export function classifyTask(task, timeZone, now, clock = taskClock(timeZone, now)) {
  const { today, tomorrow, startOfToday, startOfTomorrow } = clock;
  let overdue = false;
  let isToday = false;
  let future = null;

  if (task.startAt) {
    if (task.allDay) {
      const startDay = task.startAt;
      const endDay = task.endAt; // exclusive if set
      if (endDay) {
        overdue = task.status === "open" && endDay <= today;
        isToday = startDay < tomorrow && endDay > today;
        if (endDay > tomorrow) future = startDay > tomorrow ? startDay : tomorrow;
      } else {
        overdue = task.status === "open" && startDay < today;
        isToday = startDay === today;
        if (startDay > today) future = startDay;
      }
    } else {
      const startCmpToday = Temporal.Instant.compare(task.startAt, startOfToday);
      const startCmpTomorrow = Temporal.Instant.compare(task.startAt, startOfTomorrow);
      if (task.endAt) {
        const endCmpToday = Temporal.Instant.compare(task.endAt, startOfToday);
        const endCmpTomorrow = Temporal.Instant.compare(task.endAt, startOfTomorrow);
        overdue = task.status === "open" && Temporal.Instant.compare(task.endAt, now) <= 0 && endCmpToday <= 0;
        isToday = startCmpTomorrow < 0 && endCmpToday > 0;
        if (endCmpTomorrow > 0) future = startCmpTomorrow > 0 ? dayAt(task.startAt, timeZone) : tomorrow;
      } else {
        const startDay = dayAt(task.startAt, timeZone);
        overdue = task.status === "open" && startDay < today;
        isToday = startDay === today;
        if (startDay > today) future = startDay;
      }
    }
  }

  return {
    overdue,
    group: overdue ? "逾期截止" : isToday ? "今日安排" : null,
    future,
    inbox: !task.listId,
  };
}

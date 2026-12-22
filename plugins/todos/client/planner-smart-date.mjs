export * from '../smart-date.mjs';

export function smartTaskPatch(match) {
  if (!match) return null;
  const { cleanTitle: title, startAt, endAt, allDay, reminderAt } = match;
  // A date alone keeps a manual reminder. A time range replaces it.
  return { title, startAt, endAt, allDay, ...(!allDay || reminderAt ? { reminderAt } : {}) };
}

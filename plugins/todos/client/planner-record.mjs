const READONLY_KEYS = new Set([
  "id",
  "version",
  "createdAt",
  "updatedAt",
  "completedAt",
  "cancelledAt",
  "listName",
  "classification",
]);

export const strip = (item) =>
  Object.fromEntries(
    Object.entries(item).filter(([key]) => !READONLY_KEYS.has(key)),
  );

// Polling refreshes the visible pages. Each independent "more" button extends
// only its own group; a new view or filter always starts from the first page.
async function loadPages(call, args, previousItems, previousCursor, append) {
  const continuing = append && Boolean(previousCursor);
  let cursor = continuing ? previousCursor : null;
  const items = continuing ? [...previousItems] : [];
  const target = continuing ? items.length + 100 : Math.max(100, previousItems.length);
  let page;
  do {
    page = await call("tasks/list", { ...args, cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && items.length < target);
  return { items, cursor, page };
}

export async function loadPlannerTasks(call, model, more = false) {
  const args = {
    view: model.view === "calendar" ? "all" : model.view,
    timeZone: model.zone,
    ...(model.view === "calendar"
      ? {}
      : { query: model.query, list: model.list, priority: model.priority }),
  };
  const queryKey = JSON.stringify({ surface: model.view, ...args });
  const sameQuery = model.queryKey === queryKey;
  const state = sameQuery ? model : {};
  const result = {};
  let completedTotal = state.completedTotal;
  if (more !== "completed" || !sameQuery) {
    const { items, cursor, page } = await loadPages(call, args, state.items ?? [], state.cursor, sameQuery && more === true);
    completedTotal = page.completedTotal ?? 0;
    Object.assign(result, { items, cursor, total: page.total, counts: page.counts, completedTotal, queryKey });
  }
  if (model.completedExpanded && completedTotal && (more !== true || !sameQuery)) {
    const group = await loadPages(call, { ...args, completed: true }, state.completedItems ?? [], state.completedCursor, sameQuery && more === "completed");
    Object.assign(result, { completedItems: group.items, completedCursor: group.cursor });
  } else if (!model.completedExpanded || !completedTotal || !sameQuery) {
    Object.assign(result, { completedItems: [], completedCursor: null });
  }
  return result;
}

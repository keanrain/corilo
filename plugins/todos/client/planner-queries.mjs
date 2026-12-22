export async function loadPlannerTasks(call, model) {
  const args = {
    view: model.view === "calendar" ? "all" : model.view,
    timeZone: model.zone,
    ...(model.view === "calendar"
      ? {}
      : { query: model.query, listId: model.listId, priority: model.priority }),
  };
  const page = await call("tasks/list", args);
  const completedTotal = page.completedTotal ?? 0;
  let completedItems = [];
  if (model.completedExpanded && completedTotal) {
    const done = await call("tasks/list", { ...args, completed: true });
    completedItems = done.items;
  }
  return {
    items: page.items,
    ...(page.trashSnapshot ? { trashSnapshot: page.trashSnapshot } : {}),
    total: page.total,
    counts: page.counts ?? {},
    completedTotal,
    completedItems,
  };
}

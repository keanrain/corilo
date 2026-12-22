// Legacy tasks persist free-form options. Keep the original string on the wire
// and use the same exact cancellation semantics in the runtime and every UI.
export function isCancelDecision(choice) {
  const value = typeof choice === 'string' ? choice.trim() : '';
  return value === '取消任务' || value.toLowerCase() === 'cancel task';
}

export function decisionLabel(choice, t) {
  return isCancelDecision(choice) ? t('cancelTask') : choice;
}

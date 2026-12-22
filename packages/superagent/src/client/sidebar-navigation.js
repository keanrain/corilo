// DSH publishes the selected session before React adopts its sidebar store.
// Wait for that selection, then retry only while its store is arriving.
export function openInRightSidebar({ mounted }, sessionId, open, fallback) {
  let retry;
  const unsubscribe = mounted.subscribe(onSelection);
  const timeout = setTimeout(() => {
    cancel();
    fallback?.();
  }, 800);

  function cancel() {
    unsubscribe();
    clearTimeout(timeout);
    clearTimeout(retry);
  }

  function tryOpen() {
    try {
      open();
    } catch {
      retry = setTimeout(tryOpen, 40);
      return;
    }
    cancel();
  }

  function onSelection() {
    if (mounted.getSnapshot() === sessionId) {
      if (retry === undefined) retry = setTimeout(tryOpen, 0);
    } else if (retry !== undefined) cancel();
  }

  onSelection();
  return cancel;
}

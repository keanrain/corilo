// The host resolves file addresses. Do not turn a model-supplied path into
// an arbitrary protocol handler or a file outside the task workspace.
export function artifactTarget(raw, task, masterSessionId) {
  if (typeof raw !== 'string' || /[\x00-\x1F\x7F]/.test(raw)) return null;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      return url.username || url.password ? null : { href: url.href };
    } catch { return null; }
  }
  const sessionId = task.workerParentSessionId || masterSessionId || task.workerSessionId;
  if (!sessionId) return null;
  const path = raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  const cwd = String(task.cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const absolute = /^(?:[a-z]:)?\//i;
  const parts = path.replace(/^\//, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(path) && !absolute.test(path)) return null;
  if (absolute.test(path) && (!absolute.test(cwd) || !path.startsWith(cwd + '/'))) return null;
  const file = absolute.test(path) || !absolute.test(cwd) ? path : cwd + '/' + path;
  const segment = value => encodeURIComponent(value).replace(/%3A/gi, ':');
  return {
    sessionId,
    address: 'dsh-resource://file/session/' + segment(sessionId) + '/' + file.split('/').map(segment).join('/'),
  };
}

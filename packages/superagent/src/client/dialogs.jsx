import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ExternalLink,
  RotateCcw,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import {
  apiCall,
  emitMutated,
  formatDateTime,
  formatTokens,
  roleMeta,
  shortenPath,
  statusMeta,
} from './api.js';

// Native modal stacking keeps Tab and Escape inside the topmost dialog.
// Closing in layout cleanup lets the browser restore the opener before unmount.
function Modal({ children, label, role = 'dialog', busy, onDismiss }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    const panel = dialog.closest('.corilo-sa');
    const anchor = opener?.getBoundingClientRect();
    if (anchor) dialog.style.setProperty('--sa-origin', `${anchor.x + anchor.width / 2}px ${anchor.y + anchor.height / 2}px`);
    dialog.showModal();
    dialog.querySelector('[data-initial-focus]')?.focus();
    return () => {
      dialog.close();
      if (opener && !opener.isConnected) panel?.querySelector('[role="tab"][aria-selected="true"]')?.focus();
    };
  }, []);
  return (
    <dialog className="corilo-sa-backdrop" ref={ref} role={role} aria-modal="true" aria-label={label}
      onCancel={event => { event.preventDefault(); if (!busy) onDismiss(); }}
      onClick={event => { if (event.target === event.currentTarget && !busy) onDismiss(); }}>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel, danger = false, busy = false, t, onConfirm, onCancel }) {
  if (!open) return null;

  return (
    <Modal label={title} busy={busy} onDismiss={onCancel} role="alertdialog">
      <div className="corilo-sa-modal corilo-sa-modal-sm">
        <div className="corilo-sa-modal-head">
          <h2>{title}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onCancel} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>
        <p style={{ margin: 0, color: 'var(--ui-fg-muted)' }}>{message}</p>
        <div className="corilo-sa-modal-footer">
          <button type="button" onClick={onCancel} disabled={busy}>{t('cancelAction')}</button>
          <button type="button" className={danger ? 'sa-danger' : 'sa-primary'} disabled={busy} onClick={onConfirm}>
            {confirmLabel || t('confirmAction')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function DispatchDialog({ open, workspaces = {}, t, onClose, onNotify }) {
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [role, setRole] = useState('worker');
  const [cwdSelect, setCwdSelect] = useState('__default__');
  const [customCwd, setCustomCwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBrief('');
    setRole('worker');
    setCwdSelect('__default__');
    setCustomCwd('');
    setBusy(false);
    setError('');
  }, [open]);

  if (!open) return null;

  const aliasEntries = Object.entries(workspaces || {});

  async function submit(e) {
    e.preventDefault();
    if (busy || !title.trim() || !brief.trim()) return;
    setBusy(true);
    setError('');
    try {
      const resolvedCwd = cwdSelect === '__custom__'
        ? customCwd.trim()
        : (cwdSelect === '__default__' ? '' : cwdSelect);

      const cleanTitle = title.trim();
      await apiCall('tasks/dispatch', {
        title: cleanTitle,
        brief: brief.trim(),
        role,
        ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      });
      emitMutated({ kind: 'dispatch' });
      onNotify?.(t('taskDispatchedToast').replace('{title}', cleanTitle));
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={t('newTask')} busy={busy} onDismiss={onClose}>
      <div className="corilo-sa-modal">
        <div className="corilo-sa-modal-head">
          <h2>{t('newTask')}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onClose} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>
        <form className="corilo-sa-form" onSubmit={submit}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--ui-fg-muted)', marginBottom: 6 }}>{t('taskRole')}</div>
            <div className="corilo-sa-segmented" role="group" aria-label={t('taskRole')}>
              <button type="button" aria-pressed={role === 'worker'} disabled={busy} onClick={() => setRole('worker')}>
                {t('roleWorker')}
              </button>
              <button type="button" aria-pressed={role === 'researcher'} disabled={busy} onClick={() => setRole('researcher')}>
                {t('roleResearcher')}
              </button>
            </div>
          </div>

          <label>
            {t('taskTitle')}
            <input
              data-initial-focus
              required
              maxLength={160}
              placeholder={t('taskTitlePlaceholder')}
              value={title}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>

          <label>
            {t('taskBrief')}
            <textarea
              required
              rows={5}
              placeholder={t('taskBriefPlaceholder')}
              value={brief}
              disabled={busy}
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>

          <details className="corilo-sa-more-options">
            <summary>
              <span>{t('moreOptions')}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="corilo-sa-more-options-body">
              <label>
                {t('taskCwd')}
                <select value={cwdSelect} disabled={busy} onChange={(e) => setCwdSelect(e.target.value)}>
                  <option value="__default__">{t('cwdDefaultOption')}</option>
                  {aliasEntries.map(([alias, path]) => (
                    <option key={alias} value={alias}>{alias} ({path})</option>
                  ))}
                  <option value="__custom__">{t('cwdCustomOption')}</option>
                </select>
              </label>
              {cwdSelect === '__custom__' && (
                <label>
                  {t('taskCwdCustom')}
                  <input
                    placeholder={t('taskCwdPlaceholder')}
                    value={customCwd}
                    disabled={busy}
                    onChange={(e) => setCustomCwd(e.target.value)}
                  />
                </label>
              )}
            </div>
          </details>

          {error && <p className="corilo-sa-alert" role="alert">{error}</p>}

          <div className="corilo-sa-modal-footer">
            <button type="button" onClick={onClose} disabled={busy}>{t('cancelAction')}</button>
            <button type="submit" className="sa-primary" disabled={busy || !title.trim() || !brief.trim()}>
              {busy ? t('dispatchingTask') : t('submit')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

export function TaskDetailDialog({ taskId, workspaces = {}, t, openSession, onClose, onNotify }) {
  const [task, setTask] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!taskId) return;
    try {
      const detail = await apiCall('tasks/read', { id: taskId });
      setTask(detail);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [taskId]);

  useEffect(() => {
    setTask(null);
    setMessage('');
    setError('');
    if (taskId) void load();
  }, [taskId, load]);

  if (!taskId) return null;

  async function sendFollowup(e) {
    e.preventDefault();
    if (busy || !message.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiCall('tasks/message', { id: taskId, message: message.trim() });
      setMessage('');
      await load();
      emitMutated({ kind: 'message', id: taskId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function pickChoice(choice) {
    setBusy(true);
    setError('');
    try {
      await apiCall('tasks/decide', { id: taskId, choice, note: message.trim() });
      setMessage('');
      await load();
      emitMutated({ kind: 'decide', id: taskId });
      onNotify?.(t('decisionSent'));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function doRetry() {
    setBusy(true);
    try {
      await apiCall('tasks/retry', { id: taskId });
      await load();
      emitMutated({ kind: 'retry', id: taskId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function doCancel() {
    setBusy(true);
    try {
      await apiCall('tasks/cancel', { id: taskId });
      await load();
      emitMutated({ kind: 'cancel', id: taskId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const badge = task ? statusMeta(task.status, t) : null;
  const rMeta = task ? roleMeta(task.role, t) : null;
  const canRetry = task && ['failed', 'cancelled', 'done'].includes(task.status);
  const canCancel = task && ['queued', 'running', 'waiting_human'].includes(task.status);

  return (
    <Modal label={task?.title || taskId} busy={busy} onDismiss={onClose}>
      <div className="corilo-sa-modal">
        <div className="corilo-sa-modal-head">
          <h2>{task?.title || taskId}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onClose} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>

        {error && <p className="corilo-sa-alert" role="alert">{error}</p>}

        {task && (
          <>
            <div className="corilo-sa-meta">
              <span className="corilo-sa-pill" data-tone={badge.tone}>
                <span className="corilo-sa-dot" data-tone={badge.tone} />
                {badge.label}
              </span>
              {task.role !== 'worker' && <span className="corilo-sa-pill">{rMeta.label}</span>}
              {task.createdAt && <span>{formatDateTime(task.createdAt)}</span>}
              {task.cwd && <code title={task.cwd}>{shortenPath(task.cwd, workspaces)}</code>}
            </div>

            <div className="corilo-sa-actions">
              {task.workerSessionId && (
                <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId, task.workerParentSessionId)}>
                  <ExternalLink size={12} />{t('openWorker')}
                </button>
              )}
              {canRetry && (
                <button type="button" className="sa-sm" disabled={busy} onClick={() => void doRetry()}>
                  <RotateCcw size={12} />{t('retry')}
                </button>
              )}
              {canCancel && (
                <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => void doCancel()}>
                  <XCircle size={12} />{t('cancel')}
                </button>
              )}
            </div>

            <p className="corilo-sa-detail-brief">{task.brief}</p>

            {task.artifacts?.length > 0 && (
              <div>
                <h3 className="corilo-sa-detail-label">{t('artifactsLabel')}</h3>
                <div className="corilo-sa-artifacts" style={{ paddingLeft: 0 }}>
                  {task.artifacts.map((art, i) => (
                    <span key={`${art.label}-${i}`} className="corilo-sa-artifact">
                      <strong>{art.label}</strong>
                      <code>{art.path}</code>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {task.status === 'waiting_human' && (task.humanAction || task.lastSummary) && (
              <div className="corilo-sa-question">
                {task.lastSummary && task.lastSummary !== task.humanAction && (
                  <p className="corilo-sa-question-context">{task.lastSummary}</p>
                )}
                <div className="corilo-sa-question-label">{t('needsDecision')}</div>
                {task.humanAction && <p className="corilo-sa-question-text">{task.humanAction}</p>}
                {task.decisionOptions?.length > 0 && (
                  <div className="corilo-sa-choice-row" style={{ marginTop: 6 }}>
                    {task.decisionOptions.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        className={`sa-sm corilo-sa-choice-btn${choice === '取消任务' ? ' sa-danger' : ''}`}
                        disabled={busy}
                        onClick={() => void pickChoice(choice)}
                      >
                        {choice}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div>
              <h3 className="corilo-sa-detail-label">{t('reports')}</h3>
              {!task.reports?.length ? (
                <p style={{ margin: 0, color: 'var(--ui-fg-subtle)', fontSize: 12.5 }}>{t('noReports')}</p>
              ) : (
                <ul className="corilo-sa-reports">
                  {task.reports.map((rep) => (
                    <li key={rep.id}>
                      <div className="corilo-sa-meta">
                        <strong style={{ color: 'var(--ui-fg)' }}>{rep.kind}</strong>
                        <span>{formatDateTime(rep.createdAt)}</span>
                      </div>
                      <span style={{ whiteSpace: 'pre-wrap' }}>{rep.summary}</span>
                      {rep.humanAction && <em style={{ color: 'var(--ui-amber)' }}>{rep.humanAction}</em>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {task.status !== 'cancelled' && (
              <form className="corilo-sa-form" onSubmit={sendFollowup}>
                <textarea
                  rows={2}
                  placeholder={t('followupPlaceholder')}
                  value={message}
                  disabled={busy}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <div className="corilo-sa-modal-footer">
                  <button type="submit" className="sa-primary" disabled={busy || !message.trim()}>
                    <Send size={13} />{t('send')}
                  </button>
                </div>
              </form>
            )}

            <div className="corilo-sa-meta corilo-sa-detail-footer">
              <span>{task.id}</span>
              <span>{t('usageTokens')}: {formatTokens(task.totalTokens)} ({t('usageInOut').replace('{in}', formatTokens(task.inputTokens)).replace('{out}', formatTokens(task.outputTokens))})</span>
              <span>{t('usageTurns').replace('{turns}', String(task.turns || 0)).replace('{steps}', String(task.steps || 0))}</span>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

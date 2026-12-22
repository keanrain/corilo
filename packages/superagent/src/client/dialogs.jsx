import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { decisionLabel, isCancelDecision } from '../decision.js';
import { artifactTarget } from './artifact.js';
import {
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

const REPORT_LABELS = {
  progress: 'reportProgress', ready: 'statusDone', blocked: 'statusWaiting',
  failed: 'statusFailed', dropped: 'statusCancelled', system: 'reportSystem',
};

// Native modal stacking keeps Tab and Escape inside the topmost dialog.
// Closing in layout cleanup lets the browser restore the opener before unmount.
function Modal({ children, label, role = 'dialog', busy, onDismiss }) {
  const ref = useRef(null);
  const startedOutside = useRef(false);
  function wrapTab(event) {
    if (event.key !== 'Tab' || event.target.closest('dialog') !== ref.current) return;
    const controls = [...ref.current.querySelectorAll(
      'button:enabled, input:enabled, textarea:enabled, select:enabled, summary, a[href], [tabindex="0"]',
    )].filter(control => control.getClientRects().length && control.closest('dialog') === ref.current);
    const first = controls[0];
    const last = controls.at(-1);
    if (!first || event.target === ref.current || event.target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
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
      onKeyDown={wrapTab}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onDismiss();
      }}
      onPointerDown={event => { startedOutside.current = event.target === event.currentTarget; }}
      onClick={event => {
        if (startedOutside.current && event.target === event.currentTarget && !busy) onDismiss();
        startedOutside.current = false;
      }}>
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
          <button type="button" data-initial-focus onClick={onCancel} disabled={busy}>{t('cancelAction')}</button>
          <button type="button" className={danger ? 'sa-danger' : 'sa-primary'} disabled={busy} onClick={onConfirm}>
            {confirmLabel || t('confirmAction')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function useCancellation(t) {
  const [pending, setPending] = useState(null);
  function confirm(title, run) {
    setPending({ title, run });
  }
  const dialog = (
    <ConfirmDialog
      open={Boolean(pending)}
      title={t('cancelTask')}
      message={t('confirmCancelTask').replace('{title}', pending?.title || '')}
      confirmLabel={t('cancelTask')}
      danger
      t={t}
      onConfirm={() => { setPending(null); void pending.run(); }}
      onCancel={() => setPending(null)}
    />
  );
  return [confirm, dialog];
}

export function TaskDetailDialog({ taskId, workspaces = {}, t, openSession, openArtifact, masterSessionId, onClose, onNotify }) {
  const [confirmCancel, cancelDialog] = useCancellation(t);
  const [task, setTask] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!taskId) return;
    setError('');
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
  const canRetry = task && ['failed', 'waiting_human', 'cancelled', 'done'].includes(task.status);
  const canCancel = task && ['queued', 'running', 'waiting_human'].includes(task.status);

  return (
    <Modal label={task?.title || t('taskDetails')} busy={busy} onDismiss={onClose}>
      {cancelDialog}
      <div className="corilo-sa-modal">
        <div className="corilo-sa-modal-head">
          <h2>{task?.title || t('taskDetails')}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onClose} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>

        {error && (
          <div className="corilo-sa-alert" role="alert">
            <span>{error}</span>
            {!task && <button type="button" onClick={() => void load()}>{t('retry')}</button>}
          </div>
        )}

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
                <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => confirmCancel(task.title, doCancel)}>
                  <XCircle size={12} />{t('cancel')}
                </button>
              )}
            </div>

            <p className="corilo-sa-detail-brief">{task.brief}</p>

            {task.artifacts?.length > 0 && (
              <div>
                <h3 className="corilo-sa-detail-label">{t('artifactsLabel')}</h3>
                <div className="corilo-sa-artifacts" style={{ paddingLeft: 0 }}>
                  {task.artifacts.map((art, i) => {
                    const target = artifactTarget(art.path, task, masterSessionId);
                    return (
                      <div key={i} className="corilo-sa-artifact">
                        <strong>{art.label}</strong>
                        <code>{art.path}</code>
                        {target?.href && (
                          <a href={target.href} target="_blank" rel="noopener noreferrer">{t('openLink')}</a>
                        )}
                        {target?.address && (
                          <button type="button" className="sa-sm" onClick={() => {
                            try { openArtifact(target.sessionId, target.address); }
                            catch { setError(t('artifactUnavailable')); }
                          }}>
                            <ExternalLink size={12} />{t('openFile')}
                          </button>
                        )}
                      </div>
                    );
                  })}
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
                        className={`sa-sm corilo-sa-choice-btn${isCancelDecision(choice) ? ' sa-danger' : ''}`}
                        disabled={busy}
                        onClick={() => isCancelDecision(choice)
                          ? confirmCancel(task.title, () => pickChoice(choice))
                          : void pickChoice(choice)}
                      >
                        {decisionLabel(choice, t)}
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
                        <strong style={{ color: 'var(--ui-fg)' }}>{t(REPORT_LABELS[rep.kind] || 'reports')}</strong>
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

            <details className="corilo-sa-technical">
              <summary>{t('technicalDetails')}</summary>
              <div className="corilo-sa-meta corilo-sa-detail-footer">
                <span>{task.id}</span>
                <span>{t('usageTokens')}: {formatTokens(task.totalTokens)} ({t('usageInOut').replace('{in}', formatTokens(task.inputTokens)).replace('{out}', formatTokens(task.outputTokens))})</span>
                <span>{t('usageTurns').replace('{turns}', String(task.turns || 0)).replace('{steps}', String(task.steps || 0))}</span>
              </div>
            </details>
          </>
        )}
      </div>
    </Modal>
  );
}

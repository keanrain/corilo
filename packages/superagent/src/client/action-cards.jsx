import React, { useState } from 'react';
import { Bot, Check, ExternalLink, X } from 'lucide-react';
import { notifyMutated } from './api.js';

const ACTION_NAME = 'superagent_decision';

function parseDecisionDetails(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
  if (!taskId) return null;
  if (raw.prompt !== undefined && typeof raw.prompt !== 'string') return null;
  if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 8) return null;
  const options = [];
  for (const item of raw.options) {
    if (typeof item !== 'string' || !item.trim()) return null;
    options.push(item.trim());
  }
  if (raw.allowCustom !== undefined && typeof raw.allowCustom !== 'boolean') return null;
  return {
    taskId,
    prompt: typeof raw.prompt === 'string' ? raw.prompt.trim() : '',
    options,
    allowCustom: raw.allowCustom !== false,
  };
}

export function registerSuperagentActionCardClient(ctx, { NS = 'coriloSuperagent', openPanel, notifyToast } = {}) {
  if (typeof ctx?.inject !== 'function') return;

  function SuperagentDecisionCard({ proposal, decision, summary, fallback, act, t }) {
    const details = parseDecisionDetails(proposal?.details);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    if (!details) return fallback;

    const phase = decision?.phase || '';
    const isDecided = phase === 'decided';
    const isDismissed = phase === 'dismissed';
    const isOpen = !phase || phase === 'failed';

    async function handleDecide(choice) {
      if (busy || !choice) return;
      setBusy(true);
      setError('');
      try {
        const trimmedNote = note.trim();
        const res = await act('decide', {
          choice,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        });
        if (!res) {
          setError(t('actionCardNoReply'));
          return;
        }
        if (res.status === 'refused') {
          if (res.reason === 'not_found') setError(t('actionCardRefusedNotFound'));
          else if (res.reason === 'not_waiting') setError(t('actionCardRefusedNotWaiting'));
          else setError(t('actionCardRefusedGeneric'));
          return;
        }
        notifyMutated({ kind: 'decide', id: details.taskId });
        const toastMsg = t('actionCardDecidedToast').replace('{choice}', choice);
        if (typeof notifyToast === 'function') {
          notifyToast(toastMsg, { success: true, onOpen: openPanel });
        } else {
          ctx.get?.('contextMenus')?.notify?.(toastMsg, true);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    }

    async function handleDismiss() {
      if (busy) return;
      setBusy(true);
      setError('');
      try {
        await act('dismiss');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    }

    return (
      <div className="corilo-sa-action-card" data-phase={phase || 'open'}>
        <div className="corilo-sa-action-card-head">
          <span className="corilo-sa-action-card-badge">
            <Bot size={13} aria-hidden="true" />
            <span>{t('actionCardBadge')}</span>
          </span>
          <span className="corilo-sa-action-card-taskid">{details.taskId}</span>
        </div>

        <div className="corilo-sa-action-card-summary">{summary}</div>

        {details.prompt && (
          <p className="corilo-sa-action-card-prompt">{details.prompt}</p>
        )}

        {isOpen && (
          <>
            <div className="corilo-sa-choice-row">
              {details.options.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="sa-sm corilo-sa-choice-btn"
                  disabled={busy}
                  onClick={() => void handleDecide(choice)}
                >
                  {choice}
                </button>
              ))}
            </div>

            {details.allowCustom && (
              <div className="corilo-sa-inline-reply">
                <input
                  type="text"
                  maxLength={2000}
                  value={note}
                  disabled={busy}
                  placeholder={t('actionCardNotePlaceholder')}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            )}

            {error && <p className="corilo-sa-alert" role="alert">{error}</p>}

            <div className="corilo-sa-action-card-footer">
              <button type="button" className="sa-sm sa-ghost" disabled={busy} onClick={() => void handleDismiss()}>
                <X size={12} aria-hidden="true" />
                <span>{t('actionCardDismiss')}</span>
              </button>
            </div>
          </>
        )}

        {isDecided && (
          <div className="corilo-sa-action-card-settled">
            <div className="corilo-sa-action-card-chosen">
              <Check size={13} aria-hidden="true" />
              <span>{t('actionCardChosen').replace('{choice}', String(decision?.data?.choice || ''))}</span>
            </div>
            {decision?.data?.note && (
              <p className="corilo-sa-action-card-note">{String(decision.data.note)}</p>
            )}
            <div className="corilo-sa-action-card-footer">
              <button type="button" className="sa-sm" onClick={() => openPanel?.()}>
                <ExternalLink size={12} aria-hidden="true" />
                <span>{t('actionCardOpenSuperagent')}</span>
              </button>
            </div>
          </div>
        )}

        {isDismissed && (
          <div className="corilo-sa-action-card-footer">
            <span className="corilo-sa-pill">{t('actionCardDismissed')}</span>
          </div>
        )}
      </div>
    );
  }

  ctx.inject(['actionCards'], (scope) => {
    if (!scope?.actionCards || typeof scope.actionCards.register !== 'function') return;
    scope.effect(
      () => scope.actionCards.register({
        action: ACTION_NAME,
        locale: NS,
        Body: SuperagentDecisionCard,
      }),
      'corilo-superagent: superagent_decision action card',
    );
  });
}

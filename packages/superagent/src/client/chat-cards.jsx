import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Bot, ExternalLink } from 'lucide-react';
import {
  apiCall,
  emitMutated,
  formatTokens,
  onMutated,
  roleMeta,
  statusMeta,
} from './api.js';

function extractJsonResult(block) {
  if (!block || block.kind !== 'tool-result' || block.isError) return null;
  const parts = [];
  for (const item of block.content || []) {
    if (item?.type === 'text' && item.text) parts.push(item.text);
  }
  if (!parts.length) return null;
  try {
    return JSON.parse(parts.join('\n'));
  } catch {
    return null;
  }
}

function extractRawArgs(block) {
  const raw = block?.argsRaw || block?.call?.argsRaw;
  if (!raw || typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function LiveTaskToolCard({ block, phase, toolName, t, openSession, openPanel }) {
  const settled = phase === 'result';
  const resultJson = settled ? extractJsonResult(block) : null;
  const args = extractRawArgs(block);
  const taskId = resultJson?.id || args?.task_id || '';

  const [liveTask, setLiveTask] = useState(resultJson?.id ? resultJson : null);
  const [busyChoice, setBusyChoice] = useState('');
  const [error, setError] = useState('');

  const refreshTask = useCallback(async () => {
    if (!taskId) return;
    try {
      const next = await apiCall('tasks/read', { id: taskId });
      setLiveTask(next);
      setError('');
    } catch {}
  }, [taskId]);

  useEffect(() => {
    if (resultJson?.id) setLiveTask(resultJson);
  }, [resultJson?.id, resultJson?.status, resultJson?.updatedAt]);

  const activeStatus = liveTask?.status;
  const shouldPoll = Boolean(taskId && (!activeStatus || ['queued', 'running', 'waiting_human'].includes(activeStatus)));

  useEffect(() => {
    if (!taskId) return undefined;
    void refreshTask();
    const unsub = onMutated(() => void refreshTask());
    if (!shouldPoll) return unsub;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refreshTask();
      }
    }, 4000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [taskId, shouldPoll, refreshTask]);

  async function pickChoice(choice) {
    if (!taskId || busyChoice) return;
    setBusyChoice(choice);
    setError('');
    try {
      await apiCall('tasks/decide', { id: taskId, choice, note: '' });
      emitMutated({ kind: 'decide', id: taskId });
      await refreshTask();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyChoice('');
    }
  }

  if (settled && block?.isError) {
    return (
      <div className="corilo-sa-chat-row" style={{ color: 'var(--forest-danger)' }}>
        <Bot size={14} />
        <span>{toolName}: {block.error?.reason || block.error?.code || t('statusFailed')}</span>
      </div>
    );
  }

  const task = liveTask || resultJson;
  const title = task?.title || args?.title || (phase === 'preparing' ? t('dispatchingTask') : taskId || toolName);
  const status = task?.status || 'queued';
  const sMeta = statusMeta(status, t);
  const role = task?.role || args?.role || 'worker';
  const rMeta = roleMeta(role, t);

  return (
    <div className="corilo-sa-chat-card" aria-label={title}>
      <div className="corilo-sa-chat-card-top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span className="corilo-sa-dot" data-tone={sMeta.tone} />
          <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</strong>
          {role !== 'worker' && <span className="corilo-sa-pill">{rMeta.short}</span>}
          {task?.worktreeBranch && <span className="corilo-sa-pill">{task.worktreeBranch}</span>}
        </div>
        <span className="corilo-sa-pill" data-tone={sMeta.tone}>{sMeta.label}</span>
      </div>

      {(task?.lastSummary || args?.brief) && (
        <div style={{ fontSize: 12, color: 'var(--forest-muted)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
          {task?.lastSummary || args.brief}
        </div>
      )}

      {task?.status === 'waiting_human' && task.humanAction && (
        <div className="corilo-sa-question" style={{ padding: '7px 10px', fontSize: 12 }}>
          <strong>{t('needsDecision')}:</strong> {task.humanAction}
          {task.decisionOptions?.length > 0 && (
            <div className="corilo-sa-choice-row" style={{ marginTop: 6 }}>
              {task.decisionOptions.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="sa-sm corilo-sa-choice-btn"
                  disabled={Boolean(busyChoice)}
                  onClick={() => void pickChoice(choice)}
                >
                  {choice}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {error && <div className="corilo-sa-alert" style={{ padding: '6px 10px' }}>{error}</div>}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div className="corilo-sa-meta">
          {taskId && <span>{taskId}</span>}
          {task?.totalTokens > 0 && <span>{formatTokens(task.totalTokens)} tok</span>}
        </div>
        <div className="corilo-sa-actions">
          {task?.workerSessionId && (
            <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId)}>
              <ExternalLink size={11} />{t('openWorker')}
            </button>
          )}
          <button type="button" className="sa-sm" onClick={openPanel}>
            <ArrowUpRight size={11} />{t('openPanelBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}

function makeCompactToolRow(labelKey, summarize) {
  return function CompactSuperagentRow({ block, phase, t }) {
    const label = t(labelKey);
    if (phase !== 'result') {
      return (
        <div className="corilo-sa-chat-row">
          <Bot size={13} />
          <span>{label}…</span>
        </div>
      );
    }
    if (block?.isError) {
      return (
        <div className="corilo-sa-chat-row" style={{ color: 'var(--forest-danger)' }}>
          <Bot size={13} />
          <span>{label}：{block.error?.reason || block.error?.code || t('statusFailed')}</span>
        </div>
      );
    }
    const data = extractJsonResult(block);
    const detail = summarize(data, t);
    return (
      <div className="corilo-sa-chat-row">
        <Bot size={13} />
        <span>{label}{detail ? ` · ${detail}` : ''}</span>
      </div>
    );
  };
}

export function ComposerStatusChip({ t, onOpenPanel }) {
  const [summary, setSummary] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await apiCall('overview', { status: 'active', limit: 1 });
      setSummary(res);
    } catch {}
  }, []);

  useEffect(() => {
    void load();
    const unsub = onMutated(() => void load());
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void load();
      }
    }, 8000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [load]);

  const active = summary?.stats?.active || 0;
  const inbox = summary?.stats?.inbox || 0;
  if (!active && !inbox) return null;

  const parts = [];
  if (active > 0) parts.push(t('chipActive').replace('{n}', String(active)));
  if (inbox > 0) parts.push(t('chipInbox').replace('{n}', String(inbox)));

  return (
    <button
      type="button"
      className="corilo-sa-dock-chip"
      data-attention={inbox > 0 ? 'true' : 'false'}
      onClick={onOpenPanel}
      title={t('openPanelBtn')}
    >
      <span className="corilo-sa-dot" data-tone={inbox > 0 ? 'warn' : 'accent'} />
      <span>{parts.join(' · ')}</span>
    </button>
  );
}

export function registerChatSlots(ctx, { NS, fallbackT, openSession, openPanel }) {
  const withT = (props) => props.t || fallbackT;

  for (const toolName of ['superagent_dispatch', 'superagent_read']) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        { name: 'tool.call.toolview', key: toolName, locale: NS },
        (props) => (
          <LiveTaskToolCard
            block={props.block}
            phase={props.phase}
            toolName={toolName}
            t={withT(props)}
            openSession={openSession}
            openPanel={openPanel}
          />
        ),
      ),
    );
  }

  const compactRows = {
    superagent_list: [
      'toolLabelList',
      (data, tr) => data?.stats ? `${tr('statusRunning')} ${data.stats.running} · ${tr('inboxTitle')} ${data.stats.inbox ?? data.stats.attention ?? 0}` : '',
    ],
    superagent_message: [
      'toolLabelMessage',
      (data) => data?.title || data?.id || '',
    ],
    superagent_memory_update: [
      'toolLabelMemoryUpdate',
      (data) => data?.path || '',
    ],
  };

  for (const [toolName, [labelKey, summarize]] of Object.entries(compactRows)) {
    const Comp = makeCompactToolRow(labelKey, summarize);
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        { name: 'tool.call.toolview', key: toolName, locale: NS },
        (props) => <Comp block={props.block} phase={props.phase} t={withT(props)} />,
      ),
    );
  }

  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      { name: 'conversation.composer.dock', id: 'corilo-superagent', order: -2, locale: NS },
      (props) => <ComposerStatusChip t={withT(props)} onOpenPanel={openPanel} />,
    ),
  );
}

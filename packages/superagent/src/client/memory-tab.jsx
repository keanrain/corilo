import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Edit3, Eye, Save } from 'lucide-react';
import { apiCall, emitMutated, formatBytes, formatDateTime } from './api.js';
import { ConfirmDialog } from './dialogs.jsx';

const STARTER_TEMPLATE_ZH = `# Superagent 个人记忆

## 长期偏好
- 回复尽量简洁，先给结论再列依据或参考来源。
- 涉及修改或删除已有笔记、待办前，先停下来让我确认。

## 关注主题与日程习惯
- 在这里记录当前在读的书、研究专题、常用笔记目录或每日简报偏好。
`;

const STARTER_TEMPLATE_EN = `# Superagent Personal Memory

## Preferences
- Keep replies concise: lead with the takeaway, then cite key sources.
- Ask for confirmation before modifying or deleting existing notes or todos.

## Focus Topics & Schedule Habits
- Record current books, research topics, note locations, and daily briefing preferences.
`;

function renderInlineCode(text) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => (
    part.startsWith('`') && part.endsWith('`') && part.length > 2
      ? <code key={idx}>{part.slice(1, -1)}</code>
      : part
  ));
}

function SimpleMarkdownPreview({ content }) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const nodes = [];
  let inCode = false;
  let codeLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        nodes.push(<pre key={`code-${i}`}><code>{codeLines.join('\n')}</code></pre>);
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (line.startsWith('### ')) {
      nodes.push(<h3 key={i}>{renderInlineCode(line.slice(4))}</h3>);
    } else if (line.startsWith('## ')) {
      nodes.push(<h2 key={i}>{renderInlineCode(line.slice(3))}</h2>);
    } else if (line.startsWith('# ')) {
      nodes.push(<h1 key={i}>{renderInlineCode(line.slice(2))}</h1>);
    } else if (/^\s*[-*]\s+/.test(line)) {
      nodes.push(
        <div key={i} style={{ paddingLeft: 14, position: 'relative' }}>
          <span style={{ position: 'absolute', left: 2, color: 'var(--forest-faint)' }}>•</span>
          <span>{renderInlineCode(line.replace(/^\s*[-*]\s+/, ''))}</span>
        </div>,
      );
    } else if (!line.trim()) {
      nodes.push(<div key={i} style={{ height: 8 }} />);
    } else {
      nodes.push(<p key={i} style={{ margin: '4px 0' }}>{renderInlineCode(line)}</p>);
    }
  }
  if (inCode && codeLines.length) {
    nodes.push(<pre key="code-tail"><code>{codeLines.join('\n')}</code></pre>);
  }
  return <div className="corilo-sa-md-preview">{nodes}</div>;
}

function validateMemory(snapshot) {
  if (typeof snapshot?.content !== 'string' || typeof snapshot.revision !== 'string' || !snapshot.revision || snapshot.truncated) {
    throw new Error('Invalid memory snapshot');
  }
  return snapshot;
}

export function MemoryTab({ active, isZh = true, t, onNotify }) {
  const [mem, setMem] = useState(null);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState('edit'); // 'edit' | 'preview'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmReload, setConfirmReload] = useState(false);
  const inFlight = useRef(false);
  const dirty = mem !== null && draft !== mem.content;

  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const res = validateMemory(await apiCall('memory/read', {}));
      setMem(res);
      setDraft(res.content);
      setError('');
    } catch (err) {
      setError(err.code === 'superagent/413' ? 'memoryTooLarge' : 'memoryReadFailed');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  // Keep unsaved text and pending writes in this panel only. Re-read clean
  // snapshots on the next visit in case the coordinator updated the file.
  useEffect(() => {
    if (busy || dirty) return;
    if (!active) {
      setMem(null);
      setDraft('');
      setError('');
    } else if (!mem && !error) {
      void load();
    }
  }, [active, busy, dirty, mem, error, load]);

  if (!active) return null;
  if (!mem) return (
    <div className="corilo-sa-memory-card">
      {error ? (
        <>
          <p role="alert" className="corilo-sa-alert">{t(error)}</p>
          <button type="button" disabled={busy} onClick={() => void load()}>{t('retry')}</button>
        </>
      ) : <p role="status">{t('memoryLoading')}</p>}
    </div>
  );

  const mustReload = Boolean(error && error !== 'memorySaveFailed');

  async function save() {
    if (!dirty || inFlight.current || mustReload) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const res = validateMemory(await apiCall('memory/write', { content: draft, expectedRevision: mem.revision }));
      setMem(res);
      setError('');
      emitMutated({ kind: 'memory' });
      onNotify?.(t('memorySaved'));
    } catch (err) {
      setError(err.code === 'superagent/409' ? 'memoryConflict' : 'memorySaveFailed');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="corilo-sa-memory-card">
        <div className="corilo-sa-section-head" style={{ flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <h2 style={{ fontSize: 14, textTransform: 'none', letterSpacing: 0, color: 'var(--forest-text)' }}>
              <BookOpen size={14} />
              <span>{t('memoryTitle')}</span>
              {dirty && <span className="corilo-sa-pill" data-tone="warn">{t('unsavedChanges')}</span>}
            </h2>
            <div className="corilo-sa-meta">
              {mem?.path && <code>{mem.path}</code>}
              <span>{formatBytes(mem?.bytes || 0)}</span>
              {mem?.updatedAt && <span>{formatDateTime(mem.updatedAt, isZh ? 'zh-CN' : 'en-US')}</span>}
            </div>
          </div>

          <div className="corilo-sa-actions">
            <div className="corilo-sa-segmented" role="group">
              <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
                <Edit3 size={12} />{t('memoryEdit')}
              </button>
              <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>
                <Eye size={12} />{t('memoryPreview')}
              </button>
            </div>
            {!draft.trim() && !mustReload && (
              <button
                type="button"
                className="sa-sm"
                disabled={busy}
                onClick={() => setDraft(isZh ? STARTER_TEMPLATE_ZH : STARTER_TEMPLATE_EN)}
              >
                {t('insertTemplate')}
              </button>
            )}
            <button type="button" className="sa-primary" disabled={busy || !dirty || mustReload} onClick={() => void save()}>
              <Save size={13} />{t('saveMemory')}
            </button>
          </div>
        </div>

        <p style={{ margin: 0, fontSize: 12, color: 'var(--forest-muted)' }}>{t('memoryHint')}</p>
        {error && <p className="corilo-sa-alert" role="alert">{t(error)}</p>}
        {mustReload && (
          <div className="corilo-sa-actions">
            <button type="button" disabled={busy} onClick={() => setConfirmReload(true)}>{t('memoryReload')}</button>
            <ConfirmDialog open={confirmReload} title={t('memoryReload')} message={t('memoryDiscardWarning')}
              danger confirmLabel={t('memoryDiscard')} busy={busy} t={t}
              onCancel={() => setConfirmReload(false)}
              onConfirm={() => { setConfirmReload(false); void load(); }} />
          </div>
        )}

        {mode === 'edit' ? (
          <textarea
            className="corilo-sa-memory-editor"
            aria-label={t('memoryTitle')}
            value={draft}
            placeholder={t('memoryPlaceholder')}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
        ) : (
          draft.trim()
            ? <SimpleMarkdownPreview content={draft} />
            : <div className="corilo-sa-empty"><p>{t('memoryEmptyPreview')}</p></div>
        )}
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Edit3, Eye, Save } from 'lucide-react';
import { apiCall, emitMutated, formatBytes, formatDateTime } from './api.js';

const STARTER_TEMPLATE_ZH = `# Superagent 个人记忆

## 长期偏好
- 代码改动完成后默认附上实际运行的测试结果。
- 重要重构或涉及外部副作用时先停下来让我拍板。

## 关注项目与上下文
- 在这里记录常用仓库约定、近期主攻方向或给定时剧本参考的背景信息。
`;

const STARTER_TEMPLATE_EN = `# Superagent Personal Memory

## Preferences
- Include actual test output for coding changes.
- Pause and ask for confirmation before risky refactors or external side effects.

## Active Focus & Conventions
- Record repository conventions, preferred approaches, and topics for scheduled playbooks.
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

export function MemoryTab({ isZh = true, t, onNotify, onError, onMutated }) {
  const [mem, setMem] = useState(null);
  const [draft, setDraft] = useState('');
  const [savedText, setSavedText] = useState('');
  const [mode, setMode] = useState('edit'); // 'edit' | 'preview'
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiCall('memory/read', {});
      setMem(res);
      setDraft(res.content || '');
      setSavedText(res.content || '');
    } catch (err) {
      onError?.(err.message);
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = draft !== savedText;

  async function save() {
    setBusy(true);
    try {
      const res = await apiCall('memory/write', { content: draft });
      setMem(res);
      setSavedText(res.content);
      emitMutated({ kind: 'memory' });
      onNotify?.(t('memorySaved'));
      onMutated?.();
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 820 }}>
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
              {mem?.updatedAt && <span>{formatDateTime(mem.updatedAt)}</span>}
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
            {!draft.trim() && (
              <button
                type="button"
                className="sa-sm"
                onClick={() => setDraft(isZh ? STARTER_TEMPLATE_ZH : STARTER_TEMPLATE_EN)}
              >
                {t('insertTemplate')}
              </button>
            )}
            <button type="button" className="sa-primary" disabled={busy || !dirty} onClick={() => void save()}>
              <Save size={13} />{t('saveMemory')}
            </button>
          </div>
        </div>

        <p style={{ margin: 0, fontSize: 12, color: 'var(--forest-muted)' }}>{t('memoryHint')}</p>

        {mode === 'edit' ? (
          <textarea
            className="corilo-sa-memory-editor"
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

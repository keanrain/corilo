import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GitFork } from 'lucide-react';
import { formatTokens, roleMeta, statusMeta } from './api.js';

function computeColumns(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depthMemo = new Map();
  const visiting = new Set();

  function getDepth(id) {
    if (depthMemo.has(id)) return depthMemo.get(id);
    if (visiting.has(id)) return 0; // Guard cycles defensively
    visiting.add(id);
    const task = byId.get(id);
    let maxParent = -1;
    if (task) {
      for (const depId of task.dependsOn || []) {
        if (byId.has(depId)) maxParent = Math.max(maxParent, getDepth(depId));
      }
      if (task.parentTaskId && byId.has(task.parentTaskId)) {
        maxParent = Math.max(maxParent, getDepth(task.parentTaskId));
      }
    }
    visiting.delete(id);
    const depth = maxParent + 1;
    depthMemo.set(id, depth);
    return depth;
  }

  const cols = new Map();
  const edges = [];

  for (const t of tasks) {
    const col = getDepth(t.id);
    if (!cols.has(col)) cols.set(col, []);
    cols.get(col).push(t);

    for (const depId of t.dependsOn || []) {
      if (byId.has(depId)) {
        edges.push({ from: depId, to: t.id, kind: 'dep', done: byId.get(depId)?.status === 'done' });
      }
    }
    if (t.parentTaskId && byId.has(t.parentTaskId)) {
      edges.push({ from: t.parentTaskId, to: t.id, kind: 'review', done: byId.get(t.parentTaskId)?.status === 'done' });
    }
  }

  const orderedCols = [...cols.entries()].sort((a, b) => a[0] - b[0]);
  return { orderedCols, edges };
}

export function TaskDagView({ tasks = [], t, onSelectTask }) {
  const shellRef = useRef(null);
  const [lines, setLines] = useState([]);

  const { orderedCols, edges } = useMemo(() => computeColumns(tasks), [tasks]);

  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell || !edges.length) {
      setLines([]);
      return;
    }

    const computeLines = () => {
      const shellRect = shell.getBoundingClientRect();
      const scrollLeft = shell.scrollLeft;
      const scrollTop = shell.scrollTop;
      const nodeMap = new Map();
      for (const el of shell.querySelectorAll('[data-dag-node]')) {
        nodeMap.set(el.getAttribute('data-dag-node'), el.getBoundingClientRect());
      }

      const next = [];
      for (const edge of edges) {
        const fromRect = nodeMap.get(edge.from);
        const toRect = nodeMap.get(edge.to);
        if (!fromRect || !toRect) continue;
        const x1 = fromRect.right - shellRect.left + scrollLeft;
        const y1 = fromRect.top + fromRect.height / 2 - shellRect.top + scrollTop;
        const x2 = toRect.left - shellRect.left + scrollLeft;
        const y2 = toRect.top + toRect.height / 2 - shellRect.top + scrollTop;
        const dx = Math.max(24, Math.abs(x2 - x1) * 0.5);
        next.push({
          key: `${edge.from}->${edge.to}`,
          d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
          kind: edge.kind,
          done: edge.done,
        });
      }
      setLines(next);
    };

    computeLines();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(computeLines);
    ro.observe(shell);
    return () => ro.disconnect();
  }, [edges, tasks]);

  if (!tasks.length) {
    return (
      <div className="corilo-sa-empty">
        <GitFork size={26} />
        <h2>{t('dagEmptyTitle')}</h2>
        <p>{t('dagEmptyHint')}</p>
      </div>
    );
  }

  return (
    <div ref={shellRef} className="corilo-sa-dag-shell">
      <svg className="corilo-sa-dag-svg" width="100%" height="100%" aria-hidden="true">
        {lines.map((line) => (
          <path
            key={line.key}
            d={line.d}
            fill="none"
            stroke={line.done ? 'var(--forest-accent)' : 'var(--forest-border-strong)'}
            strokeWidth={line.done ? 2 : 1.5}
            strokeDasharray={line.kind === 'review' ? '4 4' : (line.done ? undefined : '5 3')}
          />
        ))}
      </svg>

      <div className="corilo-sa-dag-columns">
        {orderedCols.map(([depth, items]) => (
          <div key={depth} className="corilo-sa-dag-col">
            <p className="corilo-sa-dag-col-label">{t('dagStage').replace('{n}', String(depth + 1))}</p>
            {items.map((task) => {
              const sMeta = statusMeta(task.status, t);
              const rMeta = roleMeta(task.role, t);
              return (
                <button
                  key={task.id}
                  type="button"
                  data-dag-node={task.id}
                  className="corilo-sa-dag-node"
                  onClick={() => onSelectTask(task.id)}
                >
                  <div className="corilo-sa-dag-node-top">
                    <span className="corilo-sa-dot" data-tone={sMeta.tone} />
                    <span className="corilo-sa-dag-node-title">{task.title}</span>
                  </div>
                  <div className="corilo-sa-dag-node-meta">
                    <span>{sMeta.label}</span>
                    {task.role !== 'worker' && <span className="corilo-sa-pill">{rMeta.short}</span>}
                    {task.queueReason === 'waiting_deps' && (
                      <span className="corilo-sa-pill" data-tone="warn">
                        {t('queueWaitingDeps').replace('{n}', String(task.waitingDeps?.length || 0))}
                      </span>
                    )}
                    {task.totalTokens > 0 && <span>{formatTokens(task.totalTokens)} tok</span>}
                  </div>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

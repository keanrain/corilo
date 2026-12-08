import React, { useState } from 'react';
import { CalendarClock, Pause, Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiCall, emitMutated, formatDateTime, formatScheduleCadence } from './api.js';
import { ConfirmDialog } from './dialogs.jsx';

const WEEKDAYS = [
  [1, '周一', 'Mon'],
  [2, '周二', 'Tue'],
  [3, '周三', 'Wed'],
  [4, '周四', 'Thu'],
  [5, '周五', 'Fri'],
  [6, '周六', 'Sat'],
  [7, '周日', 'Sun'],
];

function detectTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

export function SchedulesTab({ data, isZh = true, t, onMutated, onNotify, onError }) {
  const [configuringId, setConfiguringId] = useState('');
  const [time, setTime] = useState('09:00');
  const [weekdays, setWeekdays] = useState([1, 2, 3, 4, 5]);
  const [cwd, setCwd] = useState('');
  const [topic, setTopic] = useState('');
  const [busyId, setBusyId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);

  const schedules = data?.schedules || [];
  const playbooks = data?.playbooks || [];
  const workspaces = data?.settings?.workspaces || {};
  const tz = detectTimeZone();

  function openConfigurator(pb) {
    if (configuringId === pb.id) {
      setConfiguringId('');
      return;
    }
    setConfiguringId(pb.id);
    setTime(pb.defaultTime || '09:00');
    setWeekdays(pb.defaultWeekdays || [1, 2, 3, 4, 5]);
    setCwd(data?.settings?.defaultCwd || Object.values(workspaces)[0] || '');
    setTopic('');
  }

  function toggleWeekday(d) {
    setWeekdays((prev) => (prev.includes(d) ? (prev.length > 1 ? prev.filter((x) => x !== d) : prev) : [...prev, d].sort((a, b) => a - b)));
  }

  async function enablePlaybook(pb) {
    setBusyId(pb.id);
    try {
      await apiCall('schedules/playbook', {
        playbookId: pb.id,
        timeZone: tz,
        time,
        ...(pb.defaultKind === 'weekly' ? { weekdays } : {}),
        ...(cwd ? { cwd } : {}),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
      });
      setConfiguringId('');
      emitMutated({ kind: 'schedule_create' });
      onNotify?.(t('playbookEnabled'));
      onMutated();
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function runNow(id) {
    setBusyId(id);
    try {
      await apiCall('schedules/run', { id });
      emitMutated({ kind: 'schedule_run', id });
      onNotify?.(t('scheduleTriggered'));
      onMutated();
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function toggleActive(sc) {
    setBusyId(sc.id);
    try {
      await apiCall('schedules/toggle', { id: sc.id, active: !sc.active });
      emitMutated({ kind: 'schedule_toggle', id: sc.id });
      onMutated();
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      await apiCall('schedules/delete', { id: deleteTarget.id });
      setDeleteTarget(null);
      emitMutated({ kind: 'schedule_delete' });
      onNotify?.(t('scheduleDeleted'));
      onMutated();
    } catch (err) {
      onError?.(err.message);
      setDeleteTarget(null);
    } finally {
      setBusyId('');
    }
  }

  if (!data?.scheduleAvailable) {
    return (
      <div className="corilo-sa-empty">
        <CalendarClock size={28} />
        <h2>{t('tabSchedules')}</h2>
        <p>{t('scheduleUnavailable')}</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {playbooks.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="corilo-sa-section-head">
            <h2>
              <Sparkles size={13} />
              <span>{t('playbooksTitle')}</span>
            </h2>
          </div>
          <div className="corilo-sa-playbooks">
            {playbooks.map((pb) => {
              const expanded = configuringId === pb.id;
              const busy = busyId === pb.id;
              return (
                <article key={pb.id} className="corilo-sa-playbook-card">
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                    <h3>{isZh ? pb.title : pb.titleEn}</h3>
                    <span className="corilo-sa-pill">{pb.defaultTime}</span>
                  </div>
                  <p>{isZh ? pb.description : pb.descriptionEn}</p>
                  {!expanded ? (
                    <div>
                      <button type="button" className="sa-sm" onClick={() => openConfigurator(pb)}>
                        <Plus size={12} />{t('enablePlaybook')}
                      </button>
                    </div>
                  ) : (
                    <div className="corilo-sa-playbook-form">
                      <div className="corilo-sa-grid-2">
                        <label style={{ fontSize: 11.5, color: 'var(--forest-muted)' }}>
                          {t('playbookTime')} ({tz})
                          <input type="time" value={time} disabled={busy} onChange={(e) => setTime(e.target.value)} />
                        </label>
                        {pb.needsCwd && (
                          <label style={{ fontSize: 11.5, color: 'var(--forest-muted)' }}>
                            {t('playbookWorkspace')}
                            <select value={cwd} disabled={busy} onChange={(e) => setCwd(e.target.value)}>
                              <option value="">{t('cwdDefaultOption')}</option>
                              {Object.entries(workspaces).map(([alias, dir]) => (
                                <option key={alias} value={dir}>{alias}</option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>
                      {pb.defaultKind === 'weekly' && (
                        <div className="corilo-sa-weekday-row">
                          {WEEKDAYS.map(([num, zhLabel, enLabel]) => (
                            <button
                              key={num}
                              type="button"
                              aria-pressed={weekdays.includes(num)}
                              disabled={busy}
                              onClick={() => toggleWeekday(num)}
                            >
                              {isZh ? zhLabel : enLabel}
                            </button>
                          ))}
                        </div>
                      )}
                      {pb.needsTopic && (
                        <input
                          placeholder={t('playbookTopicPlaceholder')}
                          value={topic}
                          disabled={busy}
                          onChange={(e) => setTopic(e.target.value)}
                        />
                      )}
                      <div className="corilo-sa-actions" style={{ justifyContent: 'flex-end' }}>
                        <button type="button" className="sa-sm" disabled={busy} onClick={() => setConfiguringId('')}>
                          {t('cancelAction')}
                        </button>
                        <button type="button" className="sa-sm sa-primary" disabled={busy} onClick={() => void enablePlaybook(pb)}>
                          {t('confirmEnable')}
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="corilo-sa-section-head">
          <h2>
            <CalendarClock size={13} />
            <span>{t('activeSchedulesTitle')}</span>
            <span className="corilo-sa-tab-count">{schedules.length}</span>
          </h2>
        </div>

        {!schedules.length ? (
          <div className="corilo-sa-empty">
            <CalendarClock size={26} />
            <h2>{t('emptySchedules')}</h2>
            <p>{t('emptySchedulesHint')}</p>
          </div>
        ) : (
          <ul className="corilo-sa-rows">
            {schedules.map((sc) => {
              const busy = busyId === sc.id;
              return (
                <li key={sc.id} className="corilo-sa-row">
                  <div className="corilo-sa-row-top">
                    <div className="corilo-sa-row-main">
                      <span className="corilo-sa-dot" data-tone={sc.active ? 'accent' : 'muted'} />
                      <strong style={{ fontSize: 13.5 }}>{sc.title}</strong>
                      <span className="corilo-sa-pill">{formatScheduleCadence(sc, t, isZh)}</span>
                      {sc.targetsMaster && <span className="corilo-sa-pill" data-tone="accent">{t('targetsMaster')}</span>}
                      <span className="corilo-sa-pill" data-tone={sc.active ? 'accent' : 'neutral'}>
                        {sc.active ? t('scheduleActive') : t('schedulePaused')}
                      </span>
                    </div>
                  </div>
                  {sc.prompt && (
                    <p className="corilo-sa-row-summary">{sc.prompt}</p>
                  )}
                  <div className="corilo-sa-row-footer">
                    <div className="corilo-sa-meta">
                      {sc.nextRunAt && <span>{t('nextRun')}: {formatDateTime(sc.nextRunAt)}</span>}
                      {sc.lastDeliveryAt && <span>{t('lastDelivered')}: {formatDateTime(sc.lastDeliveryAt)}</span>}
                    </div>
                    <div className="corilo-sa-actions">
                      <button type="button" className="sa-sm" disabled={busy || sc.executionActive} onClick={() => void runNow(sc.id)}>
                        <Play size={11} />{t('runNow')}
                      </button>
                      {sc.status !== 'ended' && (
                        <button type="button" className="sa-sm" disabled={busy} onClick={() => void toggleActive(sc)}>
                          {sc.active ? <Pause size={11} /> : <Play size={11} />}
                          {sc.active ? t('pauseSchedule') : t('resumeSchedule')}
                        </button>
                      )}
                      <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => setDeleteTarget(sc)}>
                        <Trash2 size={11} />{t('deleteSchedule')}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t('confirmDeleteScheduleTitle')}
        message={t('confirmDeleteScheduleDesc').replace('{title}', deleteTarget?.title || '')}
        confirmLabel={t('deleteSchedule')}
        danger
        busy={Boolean(busyId)}
        t={t}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

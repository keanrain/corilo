import React, { useState } from 'react';
import {
  CalendarClock,
  Check,
  History,
  Pause,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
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

const EDITABLE_KINDS = ['daily', 'weekly', 'cron', 'every'];

function detectTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

function buildTimingFromForm({ kind, time, timeZone, weekdays, expression, everySeconds }) {
  if (kind === 'daily') {
    return { kind: 'daily', daily: { time: `${time}:00`, time_zone: timeZone } };
  }
  if (kind === 'weekly') {
    return { kind: 'weekly', weekly: { time: `${time}:00`, time_zone: timeZone, weekdays } };
  }
  if (kind === 'cron') {
    return { kind: 'cron', cron: { expression: expression.trim(), time_zone: timeZone } };
  }
  if (kind === 'every') {
    return { kind: 'every', every_seconds: Math.max(60, Math.trunc(Number(everySeconds) || 60)) };
  }
  return undefined;
}

export function SchedulesTab({ data, isZh = true, t, onNotify, onError }) {
  const [configuringId, setConfiguringId] = useState('');
  const [time, setTime] = useState('09:00');
  const [weekdays, setWeekdays] = useState([1, 2, 3, 4, 5]);
  const [cwd, setCwd] = useState('');
  const [topic, setTopic] = useState('');
  const [busyId, setBusyId] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [confirmCleanInactive, setConfirmCleanInactive] = useState(false);

  // Custom schedule creation form state
  const [createOpen, setCreateOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [customKind, setCustomKind] = useState('daily');
  const [customTime, setCustomTime] = useState('09:00');
  const [customWeekdays, setCustomWeekdays] = useState([1, 2, 3, 4, 5]);
  const [customCron, setCustomCron] = useState('0 9 * * 1-5');
  const [customEverySeconds, setCustomEverySeconds] = useState('3600');

  // Inline schedule editor state
  const [editingId, setEditingId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editPrompt, setEditPrompt] = useState('');
  const [editChangeTiming, setEditChangeTiming] = useState(false);
  const [editKind, setEditKind] = useState('daily');
  const [editTime, setEditTime] = useState('09:00');
  const [editWeekdays, setEditWeekdays] = useState([1, 2, 3, 4, 5]);
  const [editCron, setEditCron] = useState('0 9 * * 1-5');
  const [editEverySeconds, setEditEverySeconds] = useState('3600');

  // Delivery history viewer state
  const [historyId, setHistoryId] = useState('');
  const [historyData, setHistoryData] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const schedules = data?.schedules || [];
  const playbooks = data?.playbooks || [];
  const workspaces = data?.settings?.workspaces || {};
  const tz = detectTimeZone();
  const endedCount = schedules.filter((sc) => sc.status === 'ended').length;
  const dateLocale = isZh ? 'zh-CN' : 'en-US';

  function findActivePlaybookSchedule(pb) {
    if (pb.enabledScheduleId) {
      const matched = schedules.find((sc) => sc.id === pb.enabledScheduleId);
      if (matched) return matched;
    }
    return schedules.find((sc) => sc.playbookId === pb.id && sc.active) || null;
  }

  function openConfigurator(pb) {
    if (configuringId === pb.id) {
      setConfiguringId('');
      return;
    }
    setConfiguringId(pb.id);
    const existing = findActivePlaybookSchedule(pb);
    setTime(existing?.time ? existing.time.slice(0, 5) : (pb.defaultTime || '09:00'));
    setWeekdays(
      Array.isArray(existing?.weekdays) && existing.weekdays.length > 0
        ? existing.weekdays
        : (pb.defaultWeekdays || [1, 2, 3, 4, 5]),
    );
    let prefilledCwd = data?.settings?.defaultCwd || Object.values(workspaces)[0] || '';
    if (pb.needsCwd && existing?.prompt) {
      const cwdMatch = /cwd:\s*"([^"]+)"/.exec(existing.prompt);
      if (cwdMatch?.[1]) prefilledCwd = cwdMatch[1];
    }
    setCwd(prefilledCwd);
    let prefilledTopic = '';
    if (pb.needsTopic && existing?.title) {
      const sepIdx = existing.title.indexOf(' · ');
      if (sepIdx !== -1) prefilledTopic = existing.title.slice(sepIdx + 3).trim();
    }
    setTopic(prefilledTopic);
  }

  function toggleWeekdayIn(setter, d) {
    setter((prev) => (prev.includes(d)
      ? (prev.length > 1 ? prev.filter((x) => x !== d) : prev)
      : [...prev, d].sort((a, b) => a - b)));
  }

  async function enablePlaybook(pb) {
    setBusyId(pb.id);
    try {
      const res = await apiCall('schedules/playbook', {
        playbookId: pb.id,
        timeZone: tz,
        time,
        locale: isZh ? 'zh' : 'en',
        ...(pb.defaultKind === 'weekly' ? { weekdays } : {}),
        ...(cwd ? { cwd } : {}),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
      });
      setConfiguringId('');
      emitMutated({ kind: 'schedule_create' });
      onNotify?.(res?.updated ? t('playbookUpdated') : t('playbookEnabled'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function createCustomSchedule(e) {
    e.preventDefault();
    if (!customTitle.trim() || !customPrompt.trim()) return;
    setBusyId('__create__');
    try {
      const timing = buildTimingFromForm({
        kind: customKind,
        time: customTime,
        timeZone: tz,
        weekdays: customWeekdays,
        expression: customCron,
        everySeconds: customEverySeconds,
      });
      await apiCall('schedules/create', {
        title: customTitle.trim(),
        prompt: customPrompt.trim(),
        timing,
      });
      setCreateOpen(false);
      setCustomTitle('');
      setCustomPrompt('');
      emitMutated({ kind: 'schedule_create' });
      onNotify?.(t('scheduleCreated'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  function openEditor(sc) {
    if (editingId === sc.id) {
      setEditingId('');
      return;
    }
    setEditingId(sc.id);
    setEditTitle(sc.title || '');
    setEditPrompt(sc.prompt || '');
    const editable = EDITABLE_KINDS.includes(sc.kind);
    setEditChangeTiming(editable);
    setEditKind(editable ? sc.kind : 'daily');
    setEditTime(sc.time ? sc.time.slice(0, 5) : '09:00');
    setEditWeekdays(Array.isArray(sc.weekdays) && sc.weekdays.length ? sc.weekdays : [1, 2, 3, 4, 5]);
    setEditCron(sc.expression || '0 9 * * 1-5');
    setEditEverySeconds(String(sc.everySeconds || 3600));
  }

  async function saveEdit(sc) {
    if (!editTitle.trim() || !editPrompt.trim()) return;
    setBusyId(sc.id);
    try {
      const patch = {
        title: editTitle.trim(),
        prompt: editPrompt.trim(),
      };
      if (editChangeTiming) {
        patch.timing = buildTimingFromForm({
          kind: editKind,
          time: editTime,
          timeZone: sc.timeZone || tz,
          weekdays: editWeekdays,
          expression: editCron,
          everySeconds: editEverySeconds,
        });
      }
      await apiCall('schedules/update', {
        id: sc.id,
        patch,
        ...(sc.updatedAt ? { expectedUpdatedAt: sc.updatedAt } : {}),
      });
      setEditingId('');
      emitMutated({ kind: 'schedule_update', id: sc.id });
      onNotify?.(t('scheduleUpdated'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function toggleHistory(sc) {
    if (historyId === sc.id) {
      setHistoryId('');
      setHistoryData(null);
      return;
    }
    setHistoryId(sc.id);
    setHistoryData(null);
    setHistoryLoading(true);
    try {
      const res = await apiCall('schedules/history', { id: sc.id, limit: 10 });
      setHistoryData(res);
    } catch (err) {
      onError?.(err.message);
      setHistoryId('');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function cleanInactive() {
    setBusyId('__clean_inactive__');
    try {
      const res = await apiCall('schedules/delete-inactive', {});
      const count = res?.deleted ?? 0;
      setConfirmCleanInactive(false);
      emitMutated({ kind: 'schedule_delete_inactive' });
      onNotify?.(t('scheduleCleanedInactive').replace('{count}', String(count)));
    } catch (err) {
      onError?.(err.message);
      setConfirmCleanInactive(false);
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
      if (editingId === deleteTarget.id) setEditingId('');
      if (historyId === deleteTarget.id) {
        setHistoryId('');
        setHistoryData(null);
      }
      setDeleteTarget(null);
      emitMutated({ kind: 'schedule_delete' });
      onNotify?.(t('scheduleDeleted'));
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
              const existingActive = findActivePlaybookSchedule(pb);
              const isEnabled = Boolean(pb.enabledScheduleId || existingActive);
              const displayTime = existingActive?.time ? existingActive.time.slice(0, 5) : pb.defaultTime;
              return (
                <article key={pb.id} className="corilo-sa-playbook-card">
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                    <h3>{isZh ? pb.title : pb.titleEn}</h3>
                    <div className="corilo-sa-actions" style={{ gap: 6 }}>
                      {isEnabled && (
                        <span className="corilo-sa-pill" data-tone="accent">
                          <Check size={11} aria-hidden="true" />
                          {t('playbookEnabledBadge')}
                        </span>
                      )}
                      <span className="corilo-sa-pill">{displayTime}</span>
                    </div>
                  </div>
                  <p>{isZh ? pb.description : pb.descriptionEn}</p>
                  {!expanded ? (
                    <div>
                      <button type="button" className="sa-sm" onClick={() => openConfigurator(pb)}>
                        {isEnabled ? <Pencil size={12} /> : <Plus size={12} />}
                        {isEnabled ? t('updatePlaybook') : t('enablePlaybook')}
                      </button>
                    </div>
                  ) : (
                    <div className="corilo-sa-playbook-form">
                      <div className={pb.needsCwd ? 'corilo-sa-grid-2' : undefined}>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--ui-fg-muted)' }}>
                          <span>{t('playbookTime')} ({tz})</span>
                          <input type="time" value={time} disabled={busy} onChange={(e) => setTime(e.target.value)} />
                        </label>
                        {pb.needsCwd && (
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--ui-fg-muted)' }}>
                            <span>{t('playbookWorkspace')}</span>
                            <select value={cwd} disabled={busy} onChange={(e) => setCwd(e.target.value)}>
                              <option value="">{t('cwdDefaultOption')}</option>
                              {Object.entries(workspaces).map(([alias, dir]) => (
                                <option key={alias} value={dir}>{alias}</option>
                              ))}
                              {cwd && !Object.values(workspaces).includes(cwd) && (
                                <option value={cwd}>{cwd}</option>
                              )}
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
                              onClick={() => toggleWeekdayIn(setWeekdays, num)}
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
                          {isEnabled ? t('confirmUpdatePlaybook') : t('confirmEnable')}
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
          <div className="corilo-sa-actions">
            {endedCount > 0 && (
              <button
                type="button"
                className="sa-sm"
                disabled={busyId === '__clean_inactive__'}
                onClick={() => setConfirmCleanInactive((v) => !v)}
              >
                <Trash2 size={12} />{t('cleanInactiveSchedules')} ({endedCount})
              </button>
            )}
            <button
              type="button"
              className="sa-sm sa-primary"
              onClick={() => setCreateOpen((v) => !v)}
            >
              {createOpen ? <X size={12} /> : <Plus size={12} />}
              {createOpen ? t('cancelAction') : t('newCustomSchedule')}
            </button>
          </div>
        </div>

        {confirmCleanInactive && endedCount > 0 && (
          <div className="corilo-sa-inline-confirm" data-danger="true">
            <span>{t('confirmCleanInactiveDesc').replace('{count}', String(endedCount))}</span>
            <div className="corilo-sa-actions">
              <button
                type="button"
                className="sa-sm"
                disabled={busyId === '__clean_inactive__'}
                onClick={() => setConfirmCleanInactive(false)}
              >
                {t('cancelAction')}
              </button>
              <button
                type="button"
                className="sa-sm sa-danger"
                disabled={busyId === '__clean_inactive__'}
                onClick={() => void cleanInactive()}
              >
                {t('confirmAction')}
              </button>
            </div>
          </div>
        )}

        {createOpen && (
          <form className="corilo-sa-schedule-editor corilo-sa-form" onSubmit={createCustomSchedule}>
            <div className="corilo-sa-grid-2">
              <label>
                {t('scheduleTitleLabel')}
                <input
                  required
                  maxLength={120}
                  value={customTitle}
                  disabled={busyId === '__create__'}
                  placeholder={t('scheduleTitlePlaceholder')}
                  onChange={(e) => setCustomTitle(e.target.value)}
                />
              </label>
              <label>
                {t('scheduleKindLabel')}
                <select
                  value={customKind}
                  disabled={busyId === '__create__'}
                  onChange={(e) => setCustomKind(e.target.value)}
                >
                  <option value="daily">{t('cadenceDaily')}</option>
                  <option value="weekly">{t('cadenceWeekly')}</option>
                  <option value="cron">{t('scheduleKindCron')}</option>
                  <option value="every">{t('scheduleKindEvery')}</option>
                </select>
              </label>
            </div>

            {(customKind === 'daily' || customKind === 'weekly') && (
              <label>
                {t('playbookTime')} ({tz})
                <input
                  type="time"
                  value={customTime}
                  disabled={busyId === '__create__'}
                  onChange={(e) => setCustomTime(e.target.value)}
                />
              </label>
            )}

            {customKind === 'weekly' && (
              <div className="corilo-sa-weekday-row">
                {WEEKDAYS.map(([num, zhLabel, enLabel]) => (
                  <button
                    key={num}
                    type="button"
                    aria-pressed={customWeekdays.includes(num)}
                    disabled={busyId === '__create__'}
                    onClick={() => toggleWeekdayIn(setCustomWeekdays, num)}
                  >
                    {isZh ? zhLabel : enLabel}
                  </button>
                ))}
              </div>
            )}

            {customKind === 'cron' && (
              <label>
                {t('scheduleCronLabel')} ({tz})
                <input
                  required
                  value={customCron}
                  disabled={busyId === '__create__'}
                  placeholder="0 9 * * 1-5"
                  onChange={(e) => setCustomCron(e.target.value)}
                />
              </label>
            )}

            {customKind === 'every' && (
              <label>
                {t('scheduleEverySecondsLabel')}
                <input
                  type="number"
                  min={60}
                  step={60}
                  required
                  value={customEverySeconds}
                  disabled={busyId === '__create__'}
                  onChange={(e) => setCustomEverySeconds(e.target.value)}
                />
              </label>
            )}

            <label>
              {t('schedulePromptLabel')}
              <textarea
                rows={3}
                required
                value={customPrompt}
                disabled={busyId === '__create__'}
                placeholder={t('schedulePromptPlaceholder')}
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            </label>

            <div className="corilo-sa-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="sa-sm" disabled={busyId === '__create__'} onClick={() => setCreateOpen(false)}>
                {t('cancelAction')}
              </button>
              <button
                type="submit"
                className="sa-sm sa-primary"
                disabled={busyId === '__create__' || !customTitle.trim() || !customPrompt.trim()}
              >
                <Plus size={12} />{t('createScheduleBtn')}
              </button>
            </div>
          </form>
        )}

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
              const isEditing = editingId === sc.id;
              const showingHistory = historyId === sc.id;
              return (
                <li key={sc.id} className="corilo-sa-row">
                  <div className="corilo-sa-row-top">
                    <div className="corilo-sa-row-main">
                      <span className="corilo-sa-dot" data-tone={sc.active ? 'accent' : 'muted'} />
                      <strong style={{ fontSize: 13.5 }}>{sc.title}</strong>
                      <span className="corilo-sa-pill">{formatScheduleCadence(sc, t, isZh)}</span>
                      {sc.targetsMaster && <span className="corilo-sa-pill" data-tone="accent">{t('targetsMaster')}</span>}
                      <span className="corilo-sa-pill" data-tone={sc.active ? 'accent' : 'neutral'}>
                        {sc.status === 'ended' ? t('scheduleEnded') : (sc.active ? t('scheduleActive') : t('schedulePaused'))}
                      </span>
                    </div>
                  </div>
                  {sc.prompt && (
                    <p className="corilo-sa-row-summary">{sc.prompt}</p>
                  )}
                  <div className="corilo-sa-row-footer">
                    <div className="corilo-sa-meta">
                      {sc.nextRunAt && <span>{t('nextRun')}: {formatDateTime(sc.nextRunAt, dateLocale)}</span>}
                      {sc.lastDeliveryAt && <span>{t('lastDelivered')}: {formatDateTime(sc.lastDeliveryAt, dateLocale)}</span>}
                    </div>
                    <div className="corilo-sa-actions">
                      <button type="button" className="sa-sm" disabled={busy || sc.executionActive} onClick={() => void runNow(sc.id)}>
                        <Play size={11} />{t('runNow')}
                      </button>
                      {sc.status !== 'ended' && (
                        <>
                          <button type="button" className="sa-sm" disabled={busy} onClick={() => openEditor(sc)}>
                            <Pencil size={11} />{t('editSchedule')}
                          </button>
                          <button type="button" className="sa-sm" disabled={busy} onClick={() => void toggleActive(sc)}>
                            {sc.active ? <Pause size={11} /> : <Play size={11} />}
                            {sc.active ? t('pauseSchedule') : t('resumeSchedule')}
                          </button>
                        </>
                      )}
                      <button type="button" className="sa-sm" disabled={busy} onClick={() => void toggleHistory(sc)}>
                        <History size={11} />{t('scheduleHistoryBtn')}
                      </button>
                      <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => setDeleteTarget(sc)}>
                        <Trash2 size={11} />{t('deleteSchedule')}
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div className="corilo-sa-schedule-editor corilo-sa-form">
                      <label>
                        {t('scheduleTitleLabel')}
                        <input
                          maxLength={120}
                          value={editTitle}
                          disabled={busy}
                          onChange={(e) => setEditTitle(e.target.value)}
                        />
                      </label>
                      <label>
                        {t('schedulePromptLabel')}
                        <textarea
                          rows={3}
                          value={editPrompt}
                          disabled={busy}
                          onChange={(e) => setEditPrompt(e.target.value)}
                        />
                      </label>
                      <label className="corilo-sa-checkbox">
                        <input
                          type="checkbox"
                          checked={editChangeTiming}
                          disabled={busy}
                          onChange={(e) => setEditChangeTiming(e.target.checked)}
                        />
                        <span>{t('scheduleEditTimingToggle')}</span>
                      </label>
                      {editChangeTiming && (
                        <>
                          <div className="corilo-sa-grid-2">
                            <label>
                              {t('scheduleKindLabel')}
                              <select value={editKind} disabled={busy} onChange={(e) => setEditKind(e.target.value)}>
                                <option value="daily">{t('cadenceDaily')}</option>
                                <option value="weekly">{t('cadenceWeekly')}</option>
                                <option value="cron">{t('scheduleKindCron')}</option>
                                <option value="every">{t('scheduleKindEvery')}</option>
                              </select>
                            </label>
                            {(editKind === 'daily' || editKind === 'weekly') && (
                              <label>
                                {t('playbookTime')} ({sc.timeZone || tz})
                                <input type="time" value={editTime} disabled={busy} onChange={(e) => setEditTime(e.target.value)} />
                              </label>
                            )}
                            {editKind === 'cron' && (
                              <label>
                                {t('scheduleCronLabel')} ({sc.timeZone || tz})
                                <input value={editCron} disabled={busy} onChange={(e) => setEditCron(e.target.value)} />
                              </label>
                            )}
                            {editKind === 'every' && (
                              <label>
                                {t('scheduleEverySecondsLabel')}
                                <input
                                  type="number"
                                  min={60}
                                  step={60}
                                  value={editEverySeconds}
                                  disabled={busy}
                                  onChange={(e) => setEditEverySeconds(e.target.value)}
                                />
                              </label>
                            )}
                          </div>
                          {editKind === 'weekly' && (
                            <div className="corilo-sa-weekday-row">
                              {WEEKDAYS.map(([num, zhLabel, enLabel]) => (
                                <button
                                  key={num}
                                  type="button"
                                  aria-pressed={editWeekdays.includes(num)}
                                  disabled={busy}
                                  onClick={() => toggleWeekdayIn(setEditWeekdays, num)}
                                >
                                  {isZh ? zhLabel : enLabel}
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                      <div className="corilo-sa-actions" style={{ justifyContent: 'flex-end' }}>
                        <button type="button" className="sa-sm" disabled={busy} onClick={() => setEditingId('')}>
                          {t('cancelAction')}
                        </button>
                        <button
                          type="button"
                          className="sa-sm sa-primary"
                          disabled={busy || !editTitle.trim() || !editPrompt.trim()}
                          onClick={() => void saveEdit(sc)}
                        >
                          {t('saveScheduleChanges')}
                        </button>
                      </div>
                    </div>
                  )}

                  {showingHistory && (
                    <div className="corilo-sa-schedule-history">
                      <div className="corilo-sa-section-head">
                        <strong>{t('scheduleHistoryTitle')}</strong>
                        <button
                          type="button"
                          className="sa-icon-btn sa-ghost sa-sm"
                          onClick={() => { setHistoryId(''); setHistoryData(null); }}
                          aria-label={t('close')}
                        >
                          <X size={12} />
                        </button>
                      </div>
                      {historyLoading ? (
                        <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{t('loadingHistory')}</p>
                      ) : !historyData?.records?.length ? (
                        <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{t('emptyScheduleHistory')}</p>
                      ) : (
                        <ul className="corilo-sa-reports">
                          {historyData.records.map((rec) => (
                            <li key={rec.messageId || rec.deliveredAt}>
                              <div className="corilo-sa-meta">
                                <strong>{formatDateTime(rec.deliveredAt, dateLocale)}</strong>
                                {rec.scheduledAt && <span>({t('scheduledAtLabel')}: {formatDateTime(rec.scheduledAt, dateLocale)})</span>}
                                {rec.targetSessionId && <code>{rec.targetSessionId}</code>}
                              </div>
                              {rec.prompt && <span className="corilo-sa-row-summary" style={{ paddingLeft: 0 }}>{rec.prompt}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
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

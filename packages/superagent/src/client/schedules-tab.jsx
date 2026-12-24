import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  CalendarClock,
  Check,
  Eye,
  EyeOff,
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
  // A playbook update and a manual edit of its schedule share the same lock.
  const pending = useRef(new Set());
  const [busyIds, setBusyIds] = useState(new Set());
  const [togglingMute, setTogglingMute] = useState(false);
  const [togglingHostWatch, setTogglingHostWatch] = useState(false);
  const cleaning = busyIds.has('__clean_inactive__');

  function begin(id) {
    const ids = pending.current;
    if (ids.has(id) || ids.has('__clean_inactive__') || (id === '__clean_inactive__' && ids.size)) return false;
    ids.add(id);
    setBusyIds(new Set(ids));
    return true;
  }

  function end(id) {
    pending.current.delete(id);
    setBusyIds(new Set(pending.current));
  }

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
  const [editVersion, setEditVersion] = useState('');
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
  const historyRequest = useRef(null);
  useEffect(() => () => historyRequest.current?.abort(), []);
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
    let prefilledCwd = data?.settings?.defaultCwd || data?.mainCwdFallback || '';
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
    const lock = findActivePlaybookSchedule(pb)?.id || pb.id;
    if (!begin(lock)) return;
    try {
      const res = await apiCall('schedules/playbook', {
        playbookId: pb.id,
        timeZone: tz,
        time,
        locale: isZh ? 'zh' : 'en',
        ...(pb.defaultKind === 'weekly' ? { weekdays } : {}),
        ...(pb.needsCwd && cwd ? { cwd } : {}),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
      });
      setConfiguringId(current => current === pb.id ? '' : current);
      emitMutated({ kind: 'schedule_create' });
      onNotify?.(res?.updated ? t('playbookUpdated') : t('playbookEnabled'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      end(lock);
    }
  }

  async function createCustomSchedule(e) {
    e.preventDefault();
    if (!customTitle.trim() || !customPrompt.trim()) return;
    if (!begin('__create__')) return;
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
      end('__create__');
    }
  }

  function openEditor(sc) {
    if (editingId === sc.id) {
      setEditingId('');
      return;
    }
    setEditingId(sc.id);
    setEditVersion(sc.updatedAt);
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
    if (!begin(sc.id)) return;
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
        ...(editVersion ? { expectedUpdatedAt: editVersion } : {}),
      });
      setEditingId(current => current === sc.id ? '' : current);
      emitMutated({ kind: 'schedule_update', id: sc.id });
      onNotify?.(t('scheduleUpdated'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      end(sc.id);
    }
  }

  function closeHistory() {
    historyRequest.current?.abort();
    historyRequest.current = null;
    setHistoryId('');
    setHistoryData(null);
    setHistoryLoading(false);
  }

  async function toggleHistory(sc) {
    closeHistory();
    if (historyId === sc.id) return;
    const controller = new AbortController();
    historyRequest.current = controller;
    setHistoryId(sc.id);
    setHistoryLoading(true);
    try {
      const res = await apiCall('schedules/history', { id: sc.id, limit: 10 }, controller.signal);
      if (!controller.signal.aborted) setHistoryData(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      onError?.(err.message);
      setHistoryId('');
    } finally {
      if (!controller.signal.aborted) setHistoryLoading(false);
    }
  }

  async function cleanInactive() {
    if (!begin('__clean_inactive__')) return;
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
      end('__clean_inactive__');
    }
  }

  async function runNow(id) {
    if (!begin(id)) return;
    try {
      await apiCall('schedules/run', { id });
      emitMutated({ kind: 'schedule_run', id });
      onNotify?.(t('scheduleTriggered'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      end(id);
    }
  }

  async function toggleActive(sc) {
    if (!begin(sc.id)) return;
    try {
      await apiCall('schedules/toggle', { id: sc.id, active: !sc.active });
      emitMutated({ kind: 'schedule_toggle', id: sc.id });
    } catch (err) {
      onError?.(err.message);
    } finally {
      end(sc.id);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    if (!begin(deleteTarget.id)) return;
    try {
      await apiCall('schedules/delete', { id: deleteTarget.id });
      if (editingId === deleteTarget.id) setEditingId('');
      if (historyId === deleteTarget.id) {
        closeHistory();
      }
      setDeleteTarget(null);
      emitMutated({ kind: 'schedule_delete' });
      onNotify?.(t('scheduleDeleted'));
    } catch (err) {
      onError?.(err.message);
      setDeleteTarget(null);
    } finally {
      end(deleteTarget.id);
    }
  }

  async function toggleHeartbeatMute() {
    if (togglingMute) return;
    const next = !(data?.heartbeat?.enabled ?? data?.settings?.heartbeatMuteValve);
    setTogglingMute(true);
    try {
      await apiCall('settings/update', { heartbeatMuteValve: next });
      emitMutated({ kind: 'settings' });
      onNotify?.(t(next ? 'heartbeatMuteEnabledToast' : 'heartbeatMuteDisabledToast'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTogglingMute(false);
    }
  }

  async function toggleHostWatch() {
    if (togglingHostWatch) return;
    const next = !(data?.heartbeat?.hostWatch?.enabled ?? data?.settings?.heartbeatHostWatch);
    setTogglingHostWatch(true);
    try {
      await apiCall('settings/update', { heartbeatHostWatch: next });
      emitMutated({ kind: 'settings' });
      onNotify?.(t(next ? 'hostWatchEnabledToast' : 'hostWatchDisabledToast'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTogglingHostWatch(false);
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

  const muteEnabled = Boolean(data?.heartbeat?.enabled ?? data?.settings?.heartbeatMuteValve);
  const muteTotalChecks = data?.heartbeat?.totalChecks ?? 0;
  const muteCount = data?.heartbeat?.mutedCount ?? 0;
  const hostWatch = data?.heartbeat?.hostWatch || {};
  const hostWatchEnabled = Boolean(hostWatch.enabled ?? data?.settings?.heartbeatHostWatch);
  const hostWatchTotalTicks = hostWatch.totalTicks ?? 0;
  const hostWatchSilentTicks = hostWatch.silentTicks ?? 0;
  const hostWatchWakeCount = hostWatch.wakeCount ?? 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <section className="corilo-sa-settings-card" style={{ padding: '12px 16px' }}>
        <div className="corilo-sa-settings-row">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 240px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>{t('settingsHeartbeatMuteLabel')}</strong>
              <span className="corilo-sa-pill" data-tone={muteEnabled ? 'accent' : undefined}>
                {muteEnabled ? t('settingsHeartbeatMuteOn') : t('settingsHeartbeatMuteOff')}
              </span>
              {muteTotalChecks > 0 && (
                <span style={{ fontSize: 11.5, color: 'var(--ui-fg-subtle)', fontVariantNumeric: 'tabular-nums' }}>
                  {t('heartbeatMutedStats').replace('{muted}', String(muteCount)).replace('{total}', String(muteTotalChecks))}
                </span>
              )}
            </div>
            <span style={{ fontSize: 12, color: 'var(--ui-fg-muted)' }}>
              {t('settingsHeartbeatMuteDesc')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={muteEnabled}
            className={muteEnabled ? 'sa-sm sa-primary' : 'sa-sm'}
            disabled={togglingMute}
            onClick={() => void toggleHeartbeatMute()}
          >
            {muteEnabled ? <BellOff size={13} /> : <Bell size={13} />}
            {muteEnabled ? t('disableMuteValve') : t('enableMuteValve')}
          </button>
        </div>

        <div className="corilo-sa-settings-row" style={{ paddingBottom: 0, borderBottom: 'none' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 240px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>{t('settingsHostWatchLabel')}</strong>
              <span className="corilo-sa-pill" data-tone={hostWatchEnabled ? 'accent' : undefined}>
                {hostWatchEnabled ? t('settingsHeartbeatMuteOn') : t('settingsHeartbeatMuteOff')}
              </span>
              {hostWatchTotalTicks > 0 && (
                <span style={{ fontSize: 11.5, color: 'var(--ui-fg-subtle)', fontVariantNumeric: 'tabular-nums' }}>
                  {t('hostWatchStats').replace('{silent}', String(hostWatchSilentTicks)).replace('{woke}', String(hostWatchWakeCount))}
                </span>
              )}
            </div>
            <span style={{ fontSize: 12, color: 'var(--ui-fg-muted)' }}>
              {t('settingsHostWatchDesc')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={hostWatchEnabled}
            className={hostWatchEnabled ? 'sa-sm sa-primary' : 'sa-sm'}
            disabled={togglingHostWatch}
            onClick={() => void toggleHostWatch()}
          >
            {hostWatchEnabled ? <Eye size={13} /> : <EyeOff size={13} />}
            {hostWatchEnabled ? t('disableHostWatch') : t('enableHostWatch')}
          </button>
        </div>
      </section>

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
              const existingActive = findActivePlaybookSchedule(pb);
              const busy = cleaning || busyIds.has(existingActive?.id || pb.id);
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
                disabled={busyIds.size > 0}
                onClick={() => setConfirmCleanInactive((v) => !v)}
              >
                <Trash2 size={12} />{t('cleanInactiveSchedules')} ({endedCount})
              </button>
            )}
            <button
              type="button"
              className="sa-sm sa-primary"
              disabled={cleaning || busyIds.has('__create__')}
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
                disabled={busyIds.size > 0}
                onClick={() => setConfirmCleanInactive(false)}
              >
                {t('cancelAction')}
              </button>
              <button
                type="button"
                className="sa-sm sa-danger"
                disabled={busyIds.size > 0}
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
                  disabled={cleaning || busyIds.has('__create__')}
                  placeholder={t('scheduleTitlePlaceholder')}
                  onChange={(e) => setCustomTitle(e.target.value)}
                />
              </label>
              <label>
                {t('scheduleKindLabel')}
                <select
                  value={customKind}
                  disabled={cleaning || busyIds.has('__create__')}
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
                  disabled={cleaning || busyIds.has('__create__')}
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
                    disabled={cleaning || busyIds.has('__create__')}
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
                  disabled={cleaning || busyIds.has('__create__')}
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
                  disabled={cleaning || busyIds.has('__create__')}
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
                disabled={cleaning || busyIds.has('__create__')}
                placeholder={t('schedulePromptPlaceholder')}
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            </label>

            <div className="corilo-sa-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="sa-sm" disabled={cleaning || busyIds.has('__create__')} onClick={() => setCreateOpen(false)}>
                {t('cancelAction')}
              </button>
              <button
                type="submit"
                className="sa-sm sa-primary"
                disabled={cleaning || busyIds.has('__create__') || !customTitle.trim() || !customPrompt.trim()}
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
              const busy = cleaning || busyIds.has(sc.id);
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
                    <details className="corilo-sa-technical">
                      <summary>{t('viewPrompt')}</summary>
                      <p>{sc.prompt}</p>
                    </details>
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
                          onClick={closeHistory}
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
                              </div>
                              {rec.prompt && (
                                <details className="corilo-sa-technical">
                                  <summary>{t('viewPrompt')}</summary>
                                  <p>{rec.prompt}</p>
                                </details>
                              )}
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
        busy={busyIds.has(deleteTarget?.id)}
        t={t}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

import React, { useEffect, useRef, useState } from 'react'
import { download, request } from './api.js'
import { previewBatch, exportBatch } from './batch-export.js'

export function BatchExport({ destination, locale, course, sessionId, disabled, refresh, t }) {
  const { editor } = destination
  const key = JSON.stringify(['batch', destination.id])
  const live = () => editor.snapshot().handoffs.get(key)
  const [preview, setPreview] = useState(null)
  const controller = useRef(null)
  const trigger = useRef(null)
  const read = (action, body, signal) => request(action, sessionId, action === 'note/export' ? { ...body, locale } : body, signal)
  useEffect(() => () => controller.current?.abort(), [])
  const batch = live()
  const rows = batch?.report ?? preview?.rows
  const count = rows?.filter(row => row.status === (batch?.report ? 'saved' : 'ready')).length

  async function inspect() {
    if (controller.current || live()?.busy) return
    const current = controller.current = new AbortController()
    setPreview({ loading: true })
    try {
      const rows = await previewBatch(course, destination, read, t('send.prefix'), current.signal)
      if (!current.signal.aborted) setPreview({ rows })
    } catch {
      if (!current.signal.aborted) setPreview({ error: true })
    } finally {
      if (controller.current === current) controller.current = null
    }
  }
  async function confirm() {
    if (live() || disabled || !count || !preview?.rows) return
    const progress = name => editor.setHandoff(key, { busy: true, name })
    progress('')
    setPreview(null)
    try {
      const report = await exportBatch(preview.rows, destination, read, progress)
      editor.setHandoff(key, { report })
      refresh()
    } catch {
      editor.setHandoff(key, null)
      setPreview({ error: true })
    }
  }
  function close() {
    if (live()?.busy) return
    controller.current?.abort()
    controller.current = null
    setPreview(null)
    editor.setHandoff(key, null)
    requestAnimationFrame(() => trigger.current?.focus())
  }

  if (!batch && !preview) return <button type="button" ref={trigger} data-action="batch-preview"
    disabled={disabled} onClick={inspect}>{t('batch.preview')}</button>
  if (batch?.busy) return <p role="status">{t('batch.writing', { name: batch.name })}</p>
  return <section className="la-batch" aria-label={t('batch.preview')}>
    {preview?.loading && <p role="status">{t('batch.checking')}</p>}
    {preview?.error && <p role="alert">{t('batch.readFailed')}</p>}
    {rows && <>
      <strong role="status">{t(batch?.report ? 'batch.done' : 'batch.count', { count, total: rows.length })}</strong>
      {!batch && <p>{t('batch.hint')}</p>}
      <ul>{rows.map(({ name, status, markdown }, index) =>
        <li key={index} data-batch-status={status}>
          {markdown ? <details><summary>{name}</summary><pre>{markdown}</pre></details> : name}
          <small>{t('batch.' + status)}</small>
        </li>)}</ul>
    </>}
    <div className="la-flex">
      <button type="button" onClick={close} data-action="batch-close">{t(batch ? 'batch.close' : 'send.cancel')}</button>
      {batch?.report && <button type="button" data-action="batch-report" onClick={() =>
        download('export-report.json', JSON.stringify(rows.map(row => ({ ...row, detail: t('batch.' + row.status) })), null, 2),
          'application/json')}>{t('batch.report')}</button>}
      {!batch && count > 0 && <button type="button" data-action="batch-confirm" className="la-primary"
        disabled={disabled} onClick={confirm}>{t('batch.confirm', { count })}</button>}
    </div>
  </section>
}

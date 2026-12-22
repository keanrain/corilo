import React, { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, BookOpen, Check, ChevronDown, Clock3, Layers, Lightbulb, RotateCcw } from 'lucide-react'
import { request, usePrompt } from './api.js'

function reply(sessionId, callId, action, payload = {}) {
  return request('question/interact', sessionId, { callId, action, ...payload })
}

// Keep unsent text through virtualized rows and tab switches in this Web page.
// Neither localStorage nor the chat composer receives a private draft.
export function createQuestionDrafts() {
  const drafts = new Map()
  return {
    read: id => drafts.get(id),
    write(id, value) {
      drafts.delete(id)
      drafts.set(id, value)
      if (drafts.size > 32) drafts.delete(drafts.keys().next().value)
    },
    clear: id => drafts.delete(id),
  }
}

function Choices({ prompt, selected, change, disabled, submit }) {
  const name = useId()
  const multiple = prompt.kind === 'multiple_choice'
  function shortcut(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    const index = Math.max('12345678'.indexOf(event.key), 'abcdefgh'.indexOf(event.key.toLowerCase()))
    if (event.key !== 'Enter' && (index < 0 || index >= prompt.options.length)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Enter') return submit()
    const input = event.currentTarget.querySelectorAll('input')[index]
    input.focus()
    input.click()
  }
  return <fieldset className="la-choices" onKeyDown={shortcut} disabled={disabled} aria-label={prompt.question}>
    {prompt.options.map((label, i) => {
      const checked = selected.includes(i)
      const letter = String.fromCharCode(65 + i)
      return <label key={i} data-checked={checked}>
        <input type={multiple ? 'checkbox' : 'radio'} name={name} checked={checked}
          onChange={() => change(multiple ? checked ? selected.filter(n => n !== i) : [...selected, i] : [i])} />
        <b>{letter}</b><span>{label}</span>
        <i aria-hidden="true">{checked && <Check size={17} strokeWidth={2.5} />}</i>
      </label>
    })}
  </fieldset>
}

function PracticeForm({ item, callId, sessionId, drafts, t }) {
  const { prompt, questionId } = item
  const [draft, set] = useState(() => drafts.read(questionId) ?? { selected: [], answer: '' })
  const [hint, showHint] = useState(item.hinted)
  const [hinted, mark] = useState(item.hinted)
  const [state, setState] = useState('idle')
  const lock = useRef(false)
  const clue = useId()
  const open = prompt.kind === 'reflection'
  const complete = open ? draft.answer.trim() : draft.selected.length
  const busy = lock.current
  function edit(patch) {
    const next = { ...draft, ...patch }
    drafts.write(questionId, next)
    set(next)
  }
  async function act(action) {
    if (lock.current || (action === 'answer' && !complete)) return
    if (action === 'hint' && hinted) { showHint(!hint); return }
    lock.current = true
    setState('busy')
    try {
      const payload = action !== 'answer' ? {} : open ? { answer: draft.answer } : { selected: draft.selected }
      const result = await reply(sessionId, callId, action, { questionId, ...payload })
      if (result.status === 'hinted') {
        mark(true)
        showHint(true)
        lock.current = false
        setState('idle')
      } else {
        drafts.clear(questionId)
        setState(result.status === 'accepted' ? 'sent' : 'closed')
      }
    } catch {
      // The same questionId can settle only once. Keep the draft on a lost receipt.
      lock.current = false
      setState('error')
    }
  }
  return <section className="la-card la-practice" data-kind={prompt.kind}>
    <header><Layers size={17} />{prompt.topic && <span>{prompt.topic}</span>}{t('practice.' + prompt.kind)}</header>
    <h2>{prompt.question}</h2>
    {open ? <textarea name="reflection" rows={5} maxLength={6000} value={draft.answer} disabled={busy}
      aria-label={t('practice.answer')} placeholder={t('practice.placeholder')} onChange={e => edit({ answer: e.target.value })}
      onKeyDown={e => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && !busy && complete) {
          e.preventDefault()
          act('answer')
        }
      }} />
      : <Choices prompt={prompt} submit={() => act('answer')} selected={draft.selected} change={selected => edit({ selected })} disabled={busy} />}
    {hint && <p className="la-clue" id={clue} role="status">{prompt.hint}</p>}
    {state === 'error' && <p role="alert">{t('practice.failed')}</p>}
    {state === 'sent' || state === 'closed' ? <small role="status">{t('practice.' + state)}</small> :
      <footer>
        <div>
          {prompt.hint && <button type="button" disabled={busy} aria-controls={clue} aria-expanded={hint}
            data-action="hint" onClick={() => act('hint')}><Lightbulb size={15} />{t(hint ? 'practice.hideHint' : 'practice.hint')}</button>}
          <button type="button" data-action="explain" disabled={busy} onClick={() => act('explain')}>{t('practice.explain')}</button>
          <button type="button" data-action="skip" disabled={busy} onClick={() => act('skip')}>{t('practice.skip')}</button>
        </div>
        <button type="button" data-action="answer" className="la-primary" disabled={busy || !complete}
          onClick={() => act('answer')}>{t('practice.submit')}<ArrowRight size={16} /></button>
      </footer>}
  </section>
}

function LivePractice({ callId, sessionId, t, drafts }) {
  const [item, set] = useState(null)
  useEffect(() => {
    let disposed = false, timer
    async function attach(attempt = 0) {
      const result = await reply(sessionId, callId, 'open').catch(() => null)
      if (disposed) return
      // Streaming can announce a tool start just before its execution.
      if (result?.status === 'ready') set(result)
      else if (attempt < 5) timer = setTimeout(() => attach(attempt + 1), 200 * (attempt + 1))
      else set({ status: 'native' })
    }
    attach()
    return () => { disposed = true; clearTimeout(timer) }
  }, [callId, sessionId])
  if (item?.status === 'ready') return <PracticeForm key={item.questionId} {...{ item, sessionId, t, callId, drafts }} />
  return <div className="la-row"><Clock3 size={14} />{t(item ? 'practice.native' : 'practice.loading')}</div>
}

export function PracticeTool({ phase, block, useSession, useAccess, callId, t, drafts, toolName }) {
  const sessionId = useSession(s => s.sessionId)
  const allowed = useAccess('session/prompt') !== false
  if (phase === 'result') return block?.isError ? <small className="la-row">{t('tool.failed')}</small> : null
  if (phase !== 'start' || !sessionId || !allowed || toolName !== 'learn_question') {
    return <div className="la-row"><Clock3 size={13} />{t(toolName === 'learn_feedback' ? 'practice.reviewing' : 'practice.loading')}</div>
  }
  return <LivePractice key={JSON.stringify([sessionId, callId])} {...{ sessionId, callId, drafts, t }} />
}

function Original({ item, t }) {
  return <>
    <p>{item.prompt.question}</p>
    {item.prompt.options && <ol type="A">{item.prompt.options.map((text, i) => <li key={i}>{text}</li>)}</ol>}
    {item.hinted && <p className="la-clue">{item.prompt.hint}</p>}
    {item.action === 'answer' && <p className="la-mine">{[...item.selected ?? [], item.answer].filter(Boolean).join(' · ')}</p>}
  </>
}

export function PracticeHistory({ item, t, ...props }) {
  const prompt = usePrompt(props)
  const receipt = item?.kind === 'feedback' ? item.original : item
  if (receipt?.kind !== 'answer' || !receipt.prompt?.question || !receipt.questionId) return null
  if (item.kind === 'answer') {
    return <details className="la-card la-receipt">
      <summary><ChevronDown size={14} />{t('practice.receipt.' + item.action)}{item.hinted && <small>{t('practice.hinted')}</small>}</summary>
      <Original item={item} t={t} />
    </details>
  }
  const { original, takeaway, explanation, contrast, reference } = item
  return <section className="la-card la-practice la-feedback">
    <header><BookOpen size={16} />{t(original.action === 'explain' ? 'practice.solution' : 'practice.feedback')}</header>
    <h2>{takeaway}</h2>
    <p>{explanation}</p>
    {contrast && <p className="la-clue">{contrast}</p>}
    {reference && <details><summary>{t('practice.reference')}</summary><p>{reference}</p></details>}
    <button type="button" className="la-retry" disabled={!prompt} title={prompt?.append ? t('chip.append') : !prompt ? t('chip.busy') : undefined}
      onClick={() => prompt?.(t('practice.retryPrompt', { title: original.prompt.topic || original.prompt.question.slice(0, 80) }))}>
      <RotateCcw size={14} />{t('practice.retry')}
    </button>
  </section>
}

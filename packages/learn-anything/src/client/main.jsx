import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { BookOpen, Map as MapIcon, NotebookPen, RefreshCw } from 'lucide-react'
import forest from '../../../../design/forest.css'
import styles from './styles.css'
import zhSource from '../../locale/zh.json'
import enSource from '../../locale/en.json'
import { STATS_KEY, createDraftRegistry, currentTopic, download, errorLabel, useDocument, usePrompt, useTutorSession } from './api.js'
import { useDestination } from './handoff.jsx'
import { MapView } from './map.jsx'
import { NotesView } from './notes.jsx'
import { ReviewChip } from './chip.jsx'
import { registerChat } from './chat-rows.jsx'

export const name = '@corilo/learn-anything'
export const inject = ['slots', 'locale', 'sidebarRightTabs', 'uiConversation']
const NS = 'coriloLearn'
// DSH reads nested package metadata at boot. Its browser locale API uses flat keys.
const dictionary = ({ meta, ...ui }) => ({ ...ui, 'meta.title': meta.title, 'meta.description': meta.description })
const zh = dictionary(zhSource), en = dictionary(enSource)
const TAB = 'corilo-learn'

function Notice({ doc, kind, t }) {
  if (doc.error) return (
    <div className="la-alert" role="alert">
      <span>{errorLabel(doc.error, t)}</span>
      {doc.error.latest !== undefined && <div className="la-flex">
        <button onClick={() => download(kind + '-draft.json', JSON.stringify(doc.draft, null, 2), 'application/json')}>
          {t('error.keepCopy')}
        </button>
        <button data-action="reload" onClick={doc.discard}>{t('map.conflictReload')}</button>
      </div>}
    </div>
  )
  if (doc.draft && doc.base?.view && !doc.busy) return <small className="la-muted">{t('tab.draftHint')}</small>
  if (doc.saved) return <span className="la-saved" role="status">{t(kind === 'map' ? 'map.savedToast' : 'notes.savedToast')}</span>
  return null
}

function LearningTab(props) {
  const sessionId = useTutorSession(props)
  const cwd = props.useSessions(s => s.byId[sessionId]?.cwd)
  if (!sessionId) return <div className="la-learning"><p className="la-empty">{props.t('error.preset')}</p></div>
  const editor = props.registry.forSession(sessionId, cwd)
  return <Desk {...props} key={editor.key} sessionId={sessionId} editor={editor} />
}

function Desk(props) {
  const { t, sessionId, useTabInfo, useProjection, editor } = props
  const { tab } = useTabInfo()
  const projection = useProjection(STATS_KEY)
  const prompt = usePrompt(props)
  const notes = useDestination(props.ctx, 'notes')
  const todos = useDestination(props.ctx, 'todos')
  const [view, setView] = useState('map')
  const [target, setTarget] = useState('')
  const { clueSeen } = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const [tick, setTick] = useState(0)
  const refresh = () => setTick(n => n + 1)
  const map = useDocument(editor, 'map', sessionId, 'map', tab.visible, projection, tick)
  const stats = map.view?.stats ?? projection
  const kpId = currentTopic(map.view, target)
  const note = useDocument(editor, 'note', sessionId, kpId, tab.visible && view === 'notes', projection, tick)
  const doc = view === 'map' ? map : note
  const drafts = [...note.pages].filter(([, page]) => page.draft)
  const topicIds = new Set(map.view?.chapters.flatMap(ch => ch.kps.map(kp => kp.id)))
  const detached = map.view ? drafts.filter(([id]) => !topicIds.has(id)) : []
  const dirty = drafts.length > 0

  function openNote(id) {
    setTarget(id)
    setView('notes')
  }

  useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions])
  useEffect(() => {
    const { view, kpId } = tab.navigation.params ?? {}
    if (kpId || view === 'notes') openNote(kpId)
    else if (view === 'map') setView('map')
  }, [tab.navigation.revision])

  return (
    <section className="la-learning" aria-label={t('tab.title')}>
      <header className="la-bar">
        <nav aria-label={t('tab.title')}>
          <button data-view="map" aria-pressed={view === 'map'} data-draft={Boolean(map.draft)} onClick={() => setView('map')}>
            <MapIcon size={15} />{t('tab.map')}
          </button>
          <button data-view="notes" aria-pressed={view === 'notes'} data-draft={dirty} onClick={() => openNote(kpId)}>
            <NotebookPen size={15} />{t('tab.notes')}
          </button>
        </nav>
        {stats && <span className="la-progress">{t('tab.statusSummary', { fluent: stats.fluent, total: stats.total })}</span>}
        <button className="la-icon" data-action="refresh" aria-label={t('tab.refresh')} title={t('tab.refresh')}
          disabled={map.busy || note.busy} onClick={refresh}><RefreshCw size={15} /></button>
      </header>
      <Notice t={t} kind={view} doc={doc} />
      <div className="la-scroll" key={view === 'map' ? view : 'note/' + kpId}>
        {view === 'notes' && detached.map(([id, page]) => <div key={id} className="la-sheet">
          {t('notes.detached', { title: page.base.view?.title ?? page.title })}
          <div className="la-flex">
            <button onClick={() => download(id + '.json', JSON.stringify(page.draft, null, 2), 'application/json')}>
              {t('error.keepCopy')}
            </button>
            <button onClick={() => note.dismiss(id)}>{t('notes.discard')}</button>
          </div>
        </div>)}
        {(doc.base === undefined || (doc.draft && !doc.base?.view)) && (view === 'map' || kpId)
          ? !doc.error && <p className="la-empty" role="status">{t('tab.loading')}</p>
          : view === 'map'
            ? <MapView todos={todos} doc={map} t={t} locale={props.locale} prompt={prompt} openNote={openNote}
                clueSeen={clueSeen} setClueSeen={editor.setClueSeen} />
            : <NotesView notes={notes} doc={note} t={t} sessionId={sessionId} openNote={openNote} course={map.view}
                goBack={() => setView('map')} anyDraft={drafts.length > detached.length} />}
      </div>
    </section>
  )
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.dataset.plugin = name
    sheet.textContent = forest + '\n' + styles
    document.head.append(sheet)
    return () => sheet.remove()
  })
  const registry = createDraftRegistry()
  ctx.effect(() => registry.listen(window))
  const t = ctx.locale.bind(NS)
  const title = () => t('tab.title')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB, kind: TAB, title, keepMounted: true,
    guide: [{ id: TAB, order: 60, title, icon: BookOpen, description: () => t('meta.description') }],
  }))
  function slot(name, options, component) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, locale: NS, ...options }, component))
  }
  slot('sidebar.right.pane.tab', { key: TAB }, props => <LearningTab {...props} ctx={ctx} registry={registry} locale={ctx.locale.getSnapshot().active} />)
  slot('sidebar.right.pane.tab.title', { key: TAB }, ({ t }) => <><BookOpen size={14} /> {t('tab.title')}</>)
  slot('conversation.composer.dock', { id: TAB, order: -1 }, ReviewChip)
  slot('conversation.hero.options', { id: TAB }, ReviewChip)
  registerChat(ctx, slot)
}

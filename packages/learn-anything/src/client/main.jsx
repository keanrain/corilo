import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Map as MapIcon, History, RefreshCw, Terminal } from 'lucide-react'
import forest from '../../../../design/forest.css'
import shadcnDsh from '../../../../design/shadcn-dsh.css'
import styles from './styles.css'
import visualStyle from './visual.css'
import questionStyle from './question.css'
import topicsPanelStyle from './topics-panel.css'
import zhSource from '../../locale/zh.json'
import enSource from '../../locale/en.json'
import { STATS_KEY, createDraftRegistry, currentTopic, download, errorLabel, request, useDocument, usePrompt, useTutorSession } from './api.js'
import { DetachedCopies, useDestination } from './handoff.jsx'
import { MapView } from './map.jsx'
import { NotesView } from './notes.jsx'
import { ReviewChip } from './chip.jsx'
import { registerChat } from './chat-rows.jsx'
import { registerNativeIntegrations } from './native-integrations.jsx'
import { canOpenSourcePreview, openMaterialSource } from './source-reader.js'
import { registerLearnActionCards } from './action-cards.jsx'
import { registerLearningIsland } from './learning-island.jsx'
import { registerStageGoalDock } from './stage-goal.jsx'
import { registerTopicsPanel } from './topics-panel.jsx'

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
      {doc.error.code === 'INVALID_REQUEST' && doc.error.message &&
        <details><summary>{t('error.details')}</summary>{doc.error.message}</details>}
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
  return <Desk {...props} key={editor.key} sessionId={sessionId} cwd={cwd} editor={editor} />
}

function Desk(props) {
  const { t, sessionId, cwd, useTabInfo, useProjection, editor } = props
  const { tab } = useTabInfo()
  const projection = useProjection(STATS_KEY)
  const prompt = usePrompt(props)
  const correct = prompt && (title => prompt(t('prompt.correctRecord', { title }), false))
  const notes = useDestination(props.ctx, 'notes', editor)
  const todos = useDestination(props.ctx, 'todos', editor)
  const canOpenSource = canOpenSourcePreview(props.ctx, tab)
  const onOpenSource = canOpenSource ? (ref, target) => {
    void openMaterialSource({
      ctx: props.ctx, tab, sessionId, cwd, ref, target, request,
      onError: () => props.ctx?.get?.('contextMenus')?.notify?.(t('source.openFailed'), false),
    })
  } : null
  const hasTerminalTab = Boolean(props.ctx?.sidebarRightTabs?.get?.('terminal'))
  const openTerminal = () => {
    if (typeof tab?.actions?.openTab === 'function') tab.actions.openTab('terminal')
    else props.ctx?.get?.('sidebarRight')?.openTab?.('terminal')
  }
  const [view, setView] = useState('map')
  const [preview, setPreview] = useState(null)
  const [target, setTarget] = useState('')
  const scroll = useRef(null)
  const mapPosition = useRef(0)
  const mapButton = useRef(null)
  const [collapsed, setCollapsed] = useState(() => new Set())
  const focusAfterNavigation = useRef(null)
  const [review, setReview] = useState(null)
  const { clueSeen } = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const [tick, setTick] = useState(0)
  const refresh = () => setTick(n => n + 1)
  const map = useDocument(editor, 'map', sessionId, 'map', tab.visible, projection, tick)
  const stats = map.base === undefined && !map.error ? projection : map.view?.stats
  const explicit = view === 'notes' && (preview != null || map.view != null)
  const kpId = currentTopic(map.view, target, explicit)
  const note = useDocument(editor, 'note', sessionId, kpId, tab.visible && view === 'notes', projection, tick)
  const doc = view === 'map' ? map : note
  const drafts = [...note.pages].filter(([, page]) => page.draft)
  const dirty = drafts.length > 0

  function openNote(id, fromMap = false, preview = null) {
    // A chat card can outlive both the cached note and the course it came from.
    // Wait for a new authorized read before starting any handoff preview.
    if (preview != null) refresh()
    setPreview(preview == null ? null : { key: preview, previous: note.pages.get(id)?.base })
    if (view === 'map') mapPosition.current = scroll.current?.scrollTop ?? 0
    focusAfterNavigation.current = fromMap ? 'notes' : null
    setTarget(id)
    setView('notes')
  }

  function backToMap() {
    focusAfterNavigation.current = 'map'
    setView('map')
  }

  function toggleChapter(id) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Keep the selected route node in sight on return. Only move focus when the
  // learner followed a node or used Back, never on background data refreshes.
  useLayoutEffect(() => {
    if (view === 'map') scroll.current.scrollTop = mapPosition.current
  }, [view])
  useLayoutEffect(() => {
    if (focusAfterNavigation.current !== view) return
    const pane = scroll.current
    if (view === 'map') {
      const node = Array.from(pane.querySelectorAll('[data-kp]')).find(item => item.dataset.kp === kpId)
      if (node?.getClientRects().length) node.focus()
      else mapButton.current.focus()
    } else {
      if (!note.view && !note.error) return
      if (document.activeElement === document.body) pane.querySelector('.la-toolbar select')?.focus()
    }
    focusAfterNavigation.current = null
  }, [view, kpId, note.view, note.error])

  useEffect(() => tab.actions.bindCommands({ refresh }), [tab.actions])
  useEffect(() => {
    const { view, kpId, review } = tab.navigation.params ?? {}
    setReview(review ?? null)
    if (kpId || view === 'notes') openNote(kpId, false, tab.navigation.params?.preview ? tab.navigation.revision : null)
    else if (view === 'map') setView('map')
  }, [tab.navigation.revision])
  useEffect(() => {
    if (!review || !tab.visible || view !== 'map' || !map.view || map.draft) return
    const chapter = map.view.chapters.find(ch => ch.kps.some(kp => kp.id === review))
    if (chapter && collapsed.has(chapter.id)) {
      toggleChapter(chapter.id)
      return
    }
    const title = Array.from(scroll.current.querySelectorAll('[data-kp]')).find(el => el.dataset.kp === review)
    const action = title?.parentElement.querySelector('[data-action="review"]:enabled') ?? title
    // The slash picker restores composer focus after its selection callback.
    const frame = requestAnimationFrame(() => {
      action?.scrollIntoView({ block: 'center' })
      action?.focus()
      setReview(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [review, tab.visible, view, map.view, map.draft, collapsed])

  return (
    <section className="la-learning" aria-label={t('tab.title')}>
      <header className="la-bar">
        <nav aria-label={t('tab.title')}>
          <button ref={mapButton} data-view="map" aria-pressed={view === 'map'} data-draft={Boolean(map.draft)}
            aria-description={map.draft ? t('tab.unsaved') : undefined} onClick={() => setView('map')}>
            <MapIcon size={15} />{t('tab.map')}
          </button>
          <button data-view="notes" aria-pressed={view === 'notes'} data-draft={dirty}
            aria-description={dirty ? t('tab.unsaved') : undefined} onClick={() => openNote(kpId)}>
            <History size={15} />{t('tab.notes')}
          </button>
        </nav>
        {stats?.total > 0 && <span className="la-progress" role="status" title={t('tab.verifiedHint')}>
          {t('tab.statusSummary', { mastered: stats.mastered, total: stats.total })}
        </span>}
        {hasTerminalTab && <button className="la-icon" data-action="open-terminal" aria-label={t('terminal.open')} title={t('terminal.open')}
          onClick={openTerminal}><Terminal size={15} /></button>}
        <button className="la-icon" data-action="refresh" aria-label={t('tab.refresh')} title={t('tab.refresh')}
          disabled={map.busy || note.busy} onClick={refresh}><RefreshCw size={15} /></button>
      </header>
      <Notice t={t} kind={view} doc={doc} />
      <div ref={scroll} className="la-scroll" key={view === 'map' ? view : 'note/' + kpId}>
        {view === 'map' && notes && map.view && !map.error && !map.draft &&
          <DetachedCopies destination={notes} course={map.view} t={t} />}
        {view === 'notes' && drafts.map(([id, page]) => <div key={id} className="la-sheet">
          {t('notes.detached', { title: page.base.view?.title ?? page.title })}
          <div className="la-flex">
            <button onClick={() => download(id + '.json', JSON.stringify(page.draft, null, 2), 'application/json')}>
              {t('error.keepCopy')}
            </button>
            <button onClick={() => note.dismiss(id)}>{t('notes.discard')}</button>
          </div>
        </div>)}
        {(doc.base === undefined || (doc.draft && !doc.base?.view) ||
          (view === 'notes' && preview && doc.base === preview.previous)) && (view === 'map' || kpId)
          ? !doc.error && <p className="la-empty" role="status">{t('tab.loading')}</p>
          : view === 'map'
            ? <MapView reviewTarget={tab.navigation.params?.review} todos={todos} doc={map} t={t} locale={props.locale} prompt={prompt} onOpenSource={onOpenSource}
                openNote={id => openNote(id, true)} notePages={note.pages} collapsed={collapsed} toggleChapter={toggleChapter}
                clueSeen={clueSeen} setClueSeen={editor.setClueSeen} />
            : <NotesView notes={notes} locale={props.locale?.startsWith('en') ? 'en' : 'zh'} refresh={refresh} preview={target === kpId ? preview?.key : null}
                correct={correct} doc={note} t={t} sessionId={sessionId} openNote={openNote} course={map.view}
                onOpenSource={onOpenSource} prompt={prompt} goBack={backToMap} anyDraft={dirty} />}
      </div>
    </section>
  )
}

function LearningGuideEntry(props) {
  const sessionId = useTutorSession(props)
  const { tab } = props.useTabInfo()
  if (!sessionId) return null
  const open = () => {
    tab.actions.openTab(props.kind, { replaceTab: true })
    tab.actions.close()
  }
  return (
    <button type="button" className="la-guide-entry" data-sidebar-right-guide-entry={props.kind} onClick={open}>
      <span className="la-guide-icon" aria-hidden="true">
        <MapIcon size={props.description === undefined ? 22 : 26} strokeWidth={1.8} />
      </span>
      <span className="la-guide-text">
        <span className="la-guide-title">{props.title}</span>
        {props.description !== undefined && <span className="la-guide-desc">{props.description}</span>}
      </span>
    </button>
  )
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.dataset.plugin = name
    sheet.textContent = [forest, shadcnDsh, styles, visualStyle, questionStyle, topicsPanelStyle].join('\n')
    document.head.append(sheet)
    return () => sheet.remove()
  })
  const registry = createDraftRegistry()
  ctx.effect(() => registry.listen(window))
  const t = ctx.locale.bind(NS)
  const title = () => t('tab.title')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB, kind: TAB, title, keepMounted: true,
    guide: [{ id: TAB, order: 60, title, icon: MapIcon, description: () => t('meta.description') }],
  }))
  function slot(name, options, component) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, locale: NS, ...options }, component))
  }
  slot('sidebar.right.tab.guide.entry', { key: TAB }, LearningGuideEntry)
  slot('sidebar.right.pane.tab', { key: TAB }, props => <LearningTab {...props} ctx={ctx} registry={registry} locale={ctx.locale.getSnapshot().active} />)
  slot('sidebar.right.pane.tab.title', { key: TAB }, ({ t }) => <><MapIcon size={14} strokeWidth={1.8} /> {t('tab.title')}</>)
  slot('conversation.composer.dock', { id: TAB, order: -1 }, ReviewChip)
  registerChat(ctx, slot)
  registerNativeIntegrations(ctx, slot, TAB)
  registerLearnActionCards(ctx, NS)
  registerLearningIsland(ctx, slot, TAB, NS)
  registerStageGoalDock(ctx, slot, TAB)
  registerTopicsPanel(ctx, { slot, t })
}

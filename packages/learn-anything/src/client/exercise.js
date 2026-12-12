import { t, useUiLocale, labels } from './locale.js'
// Pure interactive-quiz UI: an OpenUI renderer, the shared quiz context, the original
// answer components and their styles. It knows nothing about DSH, localStorage, the
// composer or mastery; the Host passes `answers`/`status`/`onAction` down and
// src/client/quiz.js adapts the Session to this surface.
import * as react from 'react'
import { createStreamingParser } from '../vendor/openui-lang-core.js'
import { Icon } from './icons.js'
import { Sources } from './sources.js'
import { createPlayRenderers, PLAY_CSS } from './play.js'
import { TaskDemo, TASK_DEMO_CSS } from './task-demo.js'
import { InlineText, QuestionText, QUESTION_TEXT_CSS } from './question-text.js'
// The library's JSON Schema, written by scripts/build.mjs from src/quiz/library.js, so
// the browser needs neither zod nor the props schemas, only the renderers below.
import schema from 'virtual:quiz-schema'

const h = react.createElement

const CONFIDENCE = [['sure', '稳'], ['unsure', '有点把握'], ['guess', '蒙的']]
const LETTERS = 'ABCDEFGHIJ'

export const QUIZ_CSS = `
.la-quiz{--ql:var(--l2,var(--la-line));--qt:var(--t,var(--la-soft));--qu:var(--u,var(--la-soft));--qm:var(--forest-motion,150ms ease);--qmn:var(--forest-mono,ui-monospace,monospace)}
.la-quiz-head{padding:30px 32px 0}
.la-quiz-title{font:700 clamp(1.375rem,7cqi,2rem)/1.4 var(--la-display,serif);margin:0;letter-spacing:-.02em;text-wrap:balance}
.la-quiz-body{display:flex;flex-direction:column;gap:28px;padding:14px 32px 24px}.la-quiz-body>div{min-width:0}
.la-practice-note,.la-retry-note,.la-scene-role{font-size:12px;font-weight:550;color:var(--la-accent);margin:0 0 5px}
.la-scene{font-size:1rem;color:light-dark(#404b45,#c8d1cc)}.la-scene .la-prose{line-height:1.8;text-wrap:pretty;max-width:32em}.la-quiz-head+.la-quiz-foot{padding-block:18px 12px}.la-quiz-head+.la-quiz-foot>div{width:100%}.la-original{padding-bottom:10px}.la-original>summary{cursor:pointer;display:flex;align-items:center;gap:6px;padding:10px 32px;color:var(--la-muted);font-size:.875rem}.la-original .la-icon{width:14px}
.la-q{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;font-size:1.0625rem;font-weight:600;margin:0 0 12px;line-height:1.65}.la-q-secondary{color:var(--la-muted);font-size:.875rem;font-weight:500;gap:7px;align-items:center;justify-content:flex-start;margin-bottom:8px}.la-q-secondary .la-icon{width:17px;color:var(--la-accent)}.la-q small{flex:none;font-weight:500;font-size:11px;color:var(--la-accent)}.la-q .la-muted{font-size:11px}
.la-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}.la-pick,.la-option,.la-code-line,.la-step{position:relative;text-align:start;font:inherit;color:inherit;border:1px solid var(--la-line);border-radius:8px;background:var(--la-paper);cursor:pointer;transition:background-color var(--qm),border-color var(--qm)}.la-pick{padding:14px;min-height:102px;display:flex;flex-direction:column;align-items:flex-start;gap:6px}.la-pick-title{font-weight:600;font-size:13px;padding-right:16px}.la-pick-detail{font-size:12px;color:var(--la-muted);line-height:1.55}.la-pick[aria-pressed=true],.la-option[aria-pressed=true]{border-color:var(--la-accent);background:var(--la-soft);box-shadow:inset 0 0 0 .5px var(--la-accent)}.la-pick[aria-pressed=true]::after{content:'✓';position:absolute;top:13px;right:13px;color:var(--la-accent);font-weight:600}.la-pick:disabled,.la-option:disabled,.la-code-line:disabled,.la-step:disabled{cursor:default}
.la-options{display:grid;gap:8px}
@container learning (min-width:521px){
 .la-options:has(>:nth-child(2):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}
}
.la-option{display:flex;align-items:center;gap:14px;border-radius:10px;border-color:transparent;background:var(--qu);min-height:54px;padding:10px 14px;font-size:1rem}.la-option[aria-pressed=true]{color:var(--la-accent);box-shadow:none;font-weight:600}
.la-option::after{content:'';margin-inline-start:auto;margin-inline-end:4px;flex:none;width:6px;height:12px;transform:rotate(45deg) scale(0);border:solid currentColor;border-width:0 2px 2px 0;transition:transform var(--qm)}
.la-option[aria-pressed=true]::after{transform:translateY(-2px) rotate(45deg)}
.la-letter{display:grid;place-items:center;flex:none;width:28px;height:28px;font:500 .875rem var(--qmn);color:var(--la-ink);background:var(--la-paper);border:1px solid var(--la-line);border-radius:50%}.la-option[aria-pressed=true] .la-letter,.la-pick[aria-pressed=true] .la-letter{border-color:transparent;color:var(--forest-fill-text,var(--la-paper));background:var(--forest-fill,var(--la-accent))}
.la-reason{display:block;box-sizing:border-box;width:100%;min-height:100px;resize:vertical;font:inherit;font-size:1rem;line-height:1.65;color:inherit;background:var(--qu);border:1px solid transparent;border-radius:8px;padding:12px 14px;transition:border-color var(--qm),box-shadow var(--qm)}.la-reason::placeholder{color:var(--la-muted);opacity:1}.la-quiz textarea.la-reason:focus{outline:2px solid transparent;box-shadow:0 0 0 3px var(--la-soft);border-color:var(--la-accent);background-color:var(--la-paper)}.la-reason[readonly]{background:var(--la-soft)}
/* Text and rules share one line height, even when the answer scrolls. */
.la-q-secondary+.la-reason{
 --rule:var(--la-line);border:0;border-radius:0;line-height:2;min-height:6em;padding:0;
 caret-color:var(--la-accent);transition:none;background:linear-gradient(transparent calc(100% - 1px),var(--rule) 0) local 0 0/100% 2em
}
.la-quiz .la-q-secondary+.la-reason:focus{--rule:var(--la-accent);box-shadow:none}
@media(forced-colors:active){.la-quiz textarea.la-reason{border:1px solid CanvasText}.la-quiz textarea.la-reason:focus{outline-color:Highlight}}
.la-boss{padding:16px;border-left:2.5px solid var(--la-gold);border-radius:0 8px 8px 0;background:color-mix(in srgb,var(--la-gold) 9%,var(--la-paper))}.la-boss-name{display:flex;align-items:center;gap:8px;color:var(--la-gold);font-weight:600;font-size:12px;margin-bottom:8px}
.la-slider{display:flex;flex-direction:column;gap:9px}.la-slider input{width:100%;accent-color:var(--la-accent);height:24px}.la-slider-value{align-self:center;font-size:28px;font-weight:650;color:var(--la-accent);letter-spacing:-.04em}.la-slider-value[data-unset=true]{font-size:12px;font-weight:400;color:var(--la-muted);letter-spacing:0}.la-slider-ends{display:flex;justify-content:space-between;font-size:11px;color:var(--la-muted)}.la-sort,.la-slots,.la-code-lines,.la-step-pool{display:flex;flex-direction:column;gap:8px}.la-sort-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;border:1px solid var(--ql);border-radius:8px;padding:11px 12px;font-size:12px}.la-sort-row[data-done=true]{background:var(--qt);border-color:color-mix(in srgb,var(--la-accent) 24%,var(--la-line))}.la-bins{display:flex;gap:6px;flex-wrap:wrap}.la-bin,.la-conf-chip{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;font:inherit;font-size:12px;font-weight:500;color:var(--la-ink);border:1px solid var(--la-line);border-radius:7px;background:var(--la-paper);padding:5px 11px;cursor:pointer;transition:background-color var(--qm),border-color var(--qm)}.la-bin[aria-pressed=true],.la-conf-chip[aria-pressed=true]{border-color:var(--la-accent);color:var(--la-accent);background:var(--la-soft)}.la-bin:disabled{cursor:default;opacity:.55}.la-bubble{border-left:2.5px solid var(--la-line);padding:11px 14px;margin:0 0 12px;background:var(--qu);border-radius:0 8px 8px 0;font-size:12px}.la-slot-name{font-size:11px;font-weight:550;color:var(--la-muted);margin-bottom:5px}.la-slot .la-reason{min-height:68px}
.la-conf{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:0 32px 24px;color:var(--la-muted);font-size:.875rem}
.la-confidence-options{display:flex;max-width:100%;gap:2px;padding:3px;background:var(--qu);border-radius:9px}
.la-conf-chip{flex:auto;min-width:0;padding:4px 12px;font-size:.8125rem;border-color:transparent;background:transparent;color:var(--la-muted);font-weight:500}
.la-conf-chip[aria-pressed=true]{background:var(--la-paper);border-color:var(--la-line);box-shadow:0 1px 4px #182b2412;font-weight:600}
.la-quiz-foot{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:0 32px 28px}.la-quiz-hint{flex-basis:100%;color:var(--la-muted);font-size:12px}.la-submit,.la-ctl{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;font-size:12px;cursor:pointer;border:0;border-radius:7px}.la-submit{min-width:min(100%,168px);min-height:44px;border-radius:24px;font-size:.9375rem;font-weight:600;padding:8px 18px;background:var(--forest-fill,var(--la-accent));color:var(--forest-fill-text,var(--la-paper));transition:background-color var(--qm),border-color var(--qm)}
.la-submit:enabled:active{transform:translateY(1px)}
.la-submit:disabled{background:var(--la-line);color:var(--la-muted);cursor:default}.la-controls{display:flex;gap:2px;flex-wrap:wrap}.la-quiz-foot .la-submit{margin-inline-start:auto}.la-quiz-foot>.la-ctl{color:var(--la-accent);padding-inline:0;font-size:.875rem;min-height:40px}.la-ctl{color:var(--la-muted);background:none;padding:5px 9px;min-height:28px}.la-ctl .la-icon{width:17px;height:17px}.la-ctl:disabled{cursor:default;opacity:.45}.la-done{display:flex;align-items:center;gap:8px;color:var(--la-accent);font-size:13px;font-weight:600}.la-quiz-foot .la-pre{margin:0;font-size:1rem;line-height:1.75}.la-quiz-foot dd{margin:0}
.la-pre dt{color:var(--la-muted);margin-bottom:4px;font-size:.875rem}
.la-pre dd+dt{margin-top:16px}.la-done+.la-pre{margin-top:10px}
.la-code-line,.la-step{display:flex;align-items:baseline;gap:12px;width:100%;font-size:12px;padding:10px 12px}.la-code-line code{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.65 var(--qmn)}.la-line-no{flex:none;min-width:22px;font:11px var(--qmn);color:var(--la-muted)}.la-code-line[aria-pressed=true]{border-color:var(--la-gold);background:color-mix(in srgb,var(--la-gold) 8%,var(--la-paper))}.la-repair{display:block;margin-top:12px}.la-repair>span{display:block;font-size:12px;color:var(--la-muted);margin-bottom:6px}.la-step-path{display:flex;gap:6px;flex-wrap:wrap;padding:12px;margin:0 0 12px;list-style:none;background:var(--qu);border-radius:8px;min-height:36px}.la-step-path li{display:flex;gap:6px;align-items:center;font-size:12px;overflow-wrap:anywhere}.la-step-path li:not(:last-child)::after{content:'→';color:var(--la-muted);margin-left:4px}.la-step-path b{display:grid;place-items:center;flex:none;width:20px;height:20px;border-radius:50%;background:var(--la-accent);color:var(--forest-check-text,var(--la-paper));font:10px var(--qmn)}.la-step[aria-pressed=true]{color:var(--la-muted);background:var(--la-soft)}.la-step-tools{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}.la-code-line:focus-visible,.la-step:focus-visible{outline:2px solid var(--la-accent);outline-offset:2px}
@container learning (max-width:520px){
 .la-quiz-head{padding:24px 20px 0}.la-quiz-body{padding:14px 20px 22px;gap:28px}
 .la-q:not(.la-q-secondary){font-size:1rem}.la-option{min-height:52px;font-size:.9375rem}
 .la-original>summary{padding-inline:20px}.la-conf{padding:0 20px 20px;gap:8px}.la-confidence-options{width:100%}.la-conf-chip{padding-inline:4px}
 .la-quiz-foot{padding:0 20px 20px}.la-cards{grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr))}
 .la-submit{min-width:0;padding-inline:10px}.la-quiz-foot .la-submit{min-width:56%}
}
@container learning (max-width:340px){
 .la-quiz-head{padding:14px 14px 0}.la-original>summary{padding-inline:14px}
 .la-quiz-body{padding:8px 14px 12px;gap:12px}.la-q{margin-bottom:6px}
 .la-scene,.la-q:not(.la-q-secondary){font-size:.875rem}.la-scene .la-prose{line-height:1.65}
 .la-option{min-height:44px;padding:6px 10px}.la-reason{min-height:68px;padding:6px 10px}.la-q-secondary+.la-reason{min-height:4em}
 .la-quiz-foot,.la-conf{padding:0 14px 10px}.la-conf{gap:3px}.la-conf-chip{padding-inline:2px}
 .la-quiz-foot .la-submit{min-width:45%;padding-inline:8px;font-size:.875rem}
}
@media(hover:hover) and (pointer:fine){.la-pick:hover:not(:disabled),.la-option:hover:not(:disabled),.la-bin:hover:not(:disabled),.la-conf-chip:hover:not(:disabled){background:var(--qt);border-color:var(--la-accent)}.la-ctl:hover:not(:disabled){color:var(--la-ink);background:var(--qt)}.la-submit:hover:not(:disabled){background:var(--forest-fill-hover,var(--la-accent))}}
.la-help{padding:16px;border-top:1px solid var(--ql);background:var(--qu)}.la-help-note{margin:0 0 11px;font-size:12px;line-height:1.6;color:var(--la-muted)}.la-help-group,.la-help-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.la-help-actions{margin-top:8px;justify-content:space-between}
.la-help-more{font-size:13px;color:var(--la-muted)}.la-help-more summary{cursor:pointer;list-style:none;padding:8px 0}.la-help-more summary:before{content:"+ "}.la-help-more[open] summary:before{content:"− "}.la-help-more .la-controls{gap:6px}.la-help-more[open]{width:100%}
@media(pointer:coarse){.la-quiz :is(button,summary,.la-ctl){min-height:44px}.la-quiz textarea{font-size:max(16px,1rem);resize:none}}
` + QUESTION_TEXT_CSS + PLAY_CSS + TASK_DEMO_CSS

/** Collects the answers of one quiz. */
const QuizContext = react.createContext(null)

function useQuizField(key, complete) {
  const quiz = react.useContext(QuizContext)
  const register = quiz?.register
  const completeRef = react.useRef(complete)
  completeRef.current = complete
  const hasComplete = typeof complete === 'function'
  react.useEffect(() => register?.(key, hasComplete ? (value) => completeRef.current(value) : undefined), [register, key, hasComplete])
  return quiz ? [quiz.answers[key], (value) => quiz.set(key, value), quiz.locked] : [undefined, () => {}, true]
}

/** A child element's props: the parser provides sub-components as element nodes. */
function nodeProps(node) {
  return node && typeof node === 'object' && 'props' in node ? node.props : node ?? {}
}

function toggle(list = [], index, multi) {
  if (!multi) return [index]
  return list.includes(index) ? list.filter((i) => i !== index) : [...list, index].sort((a, b) => a - b)
}

function composing(event) {
  return event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229
}

function QuizRoot({ props, renderNode }) {
  useUiLocale()
  const quiz = react.useContext(QuizContext)
  const isPractice = quiz?.purpose === 'practice'
  const onKeyDown = (event) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
        event.defaultPrevented || composing(event) || !quiz?.actionable) return
    event.preventDefault()
    if (!event.repeat && !event.target?.closest?.('.la-help,.la-quiz-foot button:not(.la-submit)')) quiz.submit(props.title)
  }
  const body = h('div', { className: 'la-quiz-body' }, renderNode(props.body))
  const footer = quiz && h(QuizFooter, { quiz, title: props.title })
  return h('div', { className: 'la-quiz', 'data-quiz': quiz?.id, 'data-purpose': quiz?.purpose ?? 'verify', 'aria-busy': quiz?.isStreaming, onKeyDown },
    h('header', { className: 'la-quiz-head' },
      quiz?.grading || (isPractice || quiz?.retry ? h('p', { className: isPractice ? 'la-practice-note' : 'la-retry-note' },
        isPractice ? t('理解练习 · 不计分') : t('错题重赛')) : null),
      h('h3', { className: 'la-quiz-title' }, props.title)),
    quiz?.closed && quiz.answerText
      ? h(react.Fragment, null, footer,
        h('details', { className: 'la-original' },
          h('summary', null, t('查看原题'), h(Icon, { name: 'chevron', className: 'la-chevron' })), body))
      : h(react.Fragment, null, body, footer))
}

const CLOSED_TEXT = labels({ answered: '已提交作答', reveal: '已请求讲解，本题不计入独立验证', easier: '已请求换一道简单点的', harder: '已请求换一道难一点的', break: '已暂停', superseded: '本题已结束，请在最新题卡作答' })

/**
 * Answering plus the learner's controls over the pace. Every control checks the same
 * read-only state as its disabled style, so a closed, sending or non-sendable card
 * cannot be acted on through an event handler.
 */
function QuizFooter({ quiz, title }) {
  useUiLocale()
  const [helpOpen, setHelpOpen] = react.useState(false)
  const [demoOpen, setDemoOpen] = react.useState(false)
  const helpButton = react.useRef(null)
  const returnToQuestion = () => {
    setDemoOpen(false)
    setHelpOpen(false)
    helpButton.current?.focus()
  }
  if (quiz.isStreaming) return null
  const restore = quiz.hasStashedDraft ? h('button', {
    type: 'button', className: 'la-ctl', disabled: !quiz.canRestoreDraft, onClick: quiz.restoreDraft,
  }, t('恢复原草稿')) : null
  if (quiz.closed !== null) return h('div', { className: 'la-quiz-foot', role: quiz.grading ? undefined : 'status' }, h('div', null,
    !quiz.grading ? h('span', { className: 'la-done' }, CLOSED_TEXT[quiz.closed] ?? CLOSED_TEXT.answered) : null,
    typeof quiz.answerText === 'string' && quiz.answerText ? h(AnswerReview, { text: quiz.answerText }) : null,
    quiz.closed === 'answered' ? h(Sources, { sources: quiz.sources, label: t('教材依据') }) : null,
    restore && quiz.error ? t(quiz.error) : null,
    restore))
  const missing = quiz.fields.filter((field) => !fieldComplete(field, quiz.answers[field.key])).length
  const status = t(quiz.error)
    || (quiz.readOnly ? t('只读模式，不能作答')
      : !quiz.actionable ? quiz.blocked
        : quiz.pending ? t('提交尚未确认，可以重试')
          : !quiz.fields.length ? t('题目还没有可作答的内容')
            : missing && missing < quiz.fields.length ? t('还有 {count} 处没答', { count: missing }) : '')
  const showConf = quiz.purpose !== 'practice' && !quiz.compact && quiz.canSetConfidence && quiz.fields.length && !missing
  const helpAction = (kind, label) => h('button', { type: 'button', className: 'la-bin', disabled: !quiz.actionable,
    onClick: () => quiz.help(kind, title) }, label)
  const paceAction = (kind, label) => h('button', { type: 'button', className: 'la-ctl', disabled: !quiz.actionable,
    onClick: () => quiz.close(kind, title) }, label)
  return h(react.Fragment, null,
    showConf ? h('div', { className: 'la-conf', role: 'group', 'aria-label': t('作答把握（选填）') },
      h('span', null, t('有几成把握？（选填）')),
      h('div', { className: 'la-confidence-options' }, CONFIDENCE.map(([key, text]) => h('button', {
        key, type: 'button', className: 'la-conf-chip', 'aria-pressed': quiz.confidence === key,
        onClick: () => quiz.setConfidence(quiz.confidence === key ? null : key),
      }, t(text))))) : null,
    h('div', { className: 'la-quiz-foot' },
      status ? h('span', { className: 'la-quiz-hint', role: 'status' }, status) : null,
      quiz.canStashDraft ? h('button', { type: 'button', className: 'la-bin', onClick: quiz.stashDraft }, t('暂存草稿')) : null,
      restore,
      !quiz.readOnly ? h('button', { ref: helpButton, type: 'button', className: 'la-ctl', disabled: !quiz.actionable, 'aria-expanded': helpOpen,
        onClick: () => { if (quiz.actionable) setHelpOpen((open) => !open) } }, h(Icon, { name: 'bulb' }), t('卡住了？'), quiz.hints ? ` (${quiz.hints})` : null) : null,
      !quiz.readOnly ? h('button', { type: 'button', className: 'la-submit', disabled: !quiz.actionable || !quiz.fields.length || missing > 0,
        'aria-keyshortcuts': 'Control+Enter Meta+Enter', title: t('快捷键：Ctrl/⌘ + Enter'), onClick: () => quiz.submit(title) },
      quiz.pending ? t('重试提交') : t('提交作答')) : null),
    helpOpen ? h('div', { className: 'la-help', role: 'group', 'aria-label': t('学习补给') },
      demoOpen && quiz.demoReady && quiz.helpDemo ? h(TaskDemo, {
        config: quiz.helpDemo, disabled: quiz.locked,
        onAction: (event) => event.type === 'return' ? returnToQuestion() : quiz.demoAction(title, event),
      }) : h(react.Fragment, null,
      h('p', { className: 'la-help-note' }, t('要提示后还能继续答。选「直接讲」会结束本题。')),
      h('div', { className: 'la-help-group' },
        h('button', { type: 'button', className: 'la-bin', disabled: !quiz.actionable, onClick: () => quiz.hint(title) }, quiz.hints ? t('再给个提示（已用 {count}）', { count: quiz.hints }) : t('要个提示')),
        quiz.helpDemo ? h('button', { type: 'button', className: 'la-bin', disabled: quiz.locked || (!quiz.demoReady && !quiz.actionable), onClick: () => {
          if (quiz.locked || (!quiz.demoReady && !quiz.actionable)) return
          setDemoOpen(true)
          if (!quiz.demoReady) quiz.help('demo', title)
        } }, demoOpen && !quiz.demoReady ? t('重试打开演示') : t('动手看一眼')) : null,
        helpAction('reveal', t('直接讲'))),
      h('div', { className: 'la-help-actions' },
        h('details', { className: 'la-help-more' },
          h('summary', null, t('其他帮助与换题')),
          h('div', { className: 'la-controls' }, helpAction('term', t('这个词不懂')), helpAction('approach', t('不知道从哪开始')),
            paceAction('easier', t('太难了')), paceAction('harder', t('太简单')), paceAction('break', t('歇一会儿')))),
        h('button', { type: 'button', className: 'la-ctl', onClick: returnToQuestion }, t('回到题目'))),
      demoOpen && !quiz.demoReady ? h('p', { className: 'la-help-note', role: 'status' }, t('确认补给请求后会打开演示；未确认时可以重试。')) : null)) : null)
}

// Render the transcript verbatim if any label is missing or ambiguous. Learners
// can include arrows, bullets and even the question itself in a free-form answer.
function AnswerReview({ text }) {
  const { fields } = react.useContext(QuizContext)
  const parts = text.split(/\n(?=· )/u)
  const labels = fields.map(({ key }) => `· ${key} → `)
  if (parts.length !== labels.length || !parts.every((part, i) => part.startsWith(labels[i]))) {
    return h('p', { className: 'la-pre' }, text)
  }
  return h('dl', { className: 'la-pre' }, fields.map(({ key }, i) =>
    h(react.Fragment, { key }, h('dt', null, key), h('dd', null, parts[i].slice(labels[i].length)))))
}

/** Answered: a number, non-blank text, or a non-empty list whose every entry is answered. */
function filled(value) {
  if (Array.isArray(value)) return value.length > 0 && value.every(filled)
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && value.trim() !== ''
}

/** Old components keep `filled`; play components register their own complete predicate. */
function fieldComplete(field, value) {
  return typeof field.complete === 'function' ? field.complete(value) : filled(value)
}

function Scene({ props }) {
  useUiLocale()
  return h('div', { className: 'la-scene' },
    props.who ? h('div', { className: 'la-scene-role' }, props.who) : null,
    h(QuestionText, { text: props.text }))
}

function Choice({ props }) {
  useUiLocale()
  const cards = props.cards?.map(nodeProps)
  const options = cards ?? props.options ?? []
  const [value, set, locked] = useQuizField(props.prompt)
  useQuizLabel(props.prompt, (v) => cards
    ? v.map((i) => `「${cards[i]?.title}」`).join('、')
    : v.map((i) => `${LETTERS[i]}. ${options[i]}`).join('；'))
  const choose = (i) => set(toggle(value, i, props.multi))
  const onKeyDown = (event) => {
    if (locked || event.key.length !== 1 || event.defaultPrevented || event.repeat || composing(event) || event.metaKey || event.ctrlKey || event.altKey) return
    const idx = /^[0-9]$/.test(event.key) ? (Number(event.key) || 10) - 1 : LETTERS.indexOf(event.key.toUpperCase())
    if (idx >= 0 && idx < options.length) {
      event.preventDefault()
      choose(idx)
    }
  }
  return h('div', null,
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt }), props.multi ? h('span', { className: 'la-muted' }, t('（可多选）')) : null),
    h('div', { className: cards ? 'la-cards' : 'la-options', onKeyDown }, options.map((option, i) => h('button', {
      key: i, type: 'button', className: cards ? 'la-pick' : 'la-option', disabled: locked,
      'aria-pressed': (value ?? []).includes(i), onClick: () => choose(i),
    }, h('span', { className: 'la-letter', 'aria-hidden': cards ? true : undefined }, LETTERS[i]),
    cards ? h('div', { className: 'la-pick-title' }, h(InlineText, { text: option.title })) : h(InlineText, { text: option }),
    cards && option.detail ? h('div', { className: 'la-pick-detail' }, h(InlineText, { text: option.detail })) : null))))
}

function Reason({ props }) {
  useUiLocale()
  const [value, set, locked] = useQuizField(props.prompt)
  useQuizLabel(props.prompt, (v) => v.trim())
  return h('div', null,
    h('p', { className: 'la-q la-q-secondary' }, h(Icon, { name: 'pen' }), h(InlineText, { text: props.prompt })),
    h('textarea', {
      className: 'la-reason', 'aria-label': props.prompt, value: value ?? '', readOnly: locked, placeholder: props.placeholder ?? t('用你自己的话写'),
      onChange: (event) => set(event.target.value),
    }))
}

function Boss({ props }) {
  useUiLocale()
  return h('div', { className: 'la-boss' },
    h('div', { className: 'la-boss-name' }, h(Icon, { name: 'spark' }), t('进阶挑战 · {title}', { title: props.title })),
    h(QuestionText, { text: props.text }))
}

function Slider({ props }) {
  useUiLocale()
  const [value, set, locked] = useQuizField(props.prompt)
  const unit = props.unit ?? ''
  useQuizLabel(props.prompt, (v) => `${v}${unit}`)
  const min = Number(props.min ?? 0)
  const max = Number(props.max ?? 100)
  const step = Number(props.step ?? 1) || 1
  const shown = value ?? min + Math.round((max - min) / 2 / step) * step
  // A click on the thumb without moving fires no change, so releasing it also counts as an answer.
  const commit = (event) => set(Number(event.target.value))
  const [left, right] = props.labels ?? []
  return h('div', { className: 'la-slider' },
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt })),
    h('span', { className: 'la-slider-value', 'data-unset': value === undefined }, value === undefined ? t('拖动滑块给出你的估计') : `${value}${unit}`),
    h('input', { type: 'range', min, max, step, value: shown, disabled: locked, 'aria-label': props.prompt, onChange: commit, onPointerUp: commit }),
    h('div', { className: 'la-slider-ends' },
      h('span', null, `${min}${unit}${left ? ` · ${left}` : ''}`),
      h('span', null, `${right ? `${right} · ` : ''}${max}${unit}`)))
}

function Sorter({ props }) {
  useUiLocale()
  const bins = props.bins ?? []
  const items = props.items ?? []
  const [value, set, locked] = useQuizField(props.prompt)
  useQuizLabel(props.prompt, (v) => items.map((item, i) => `${item}→${bins[v[i]]}`).join('；'))
  const current = value ?? items.map(() => null)
  const assign = (i, b) => set(current.map((x, j) => (j === i ? b : x)))
  return h('div', null,
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt })),
    h('div', { className: 'la-sort' }, items.map((item, i) => h('div', { key: i, className: 'la-sort-row', 'data-done': current[i] !== null },
      h(InlineText, { text: item }),
      h('span', { className: 'la-bins' }, bins.map((bin, b) => h('button', {
        key: b, type: 'button', className: 'la-bin', disabled: locked, 'aria-pressed': current[i] === b, onClick: () => assign(i, b),
      }, bin)))))))
}

function SpotError({ props }) {
  useUiLocale()
  const lines = props.lines ?? []
  const [value, set, locked] = useQuizField(props.prompt)
  const current = Array.isArray(value) ? value : [null, '']
  useQuizLabel(props.prompt, (v) => `第 ${v[0]} 行「${lines[v[0] - 1] ?? ''}」；修正：${String(v[1] ?? '').trim()}`)
  return h('div', null,
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt }), h('small', null, t('定位 → 修复'))),
    h('div', { className: 'la-code-lines', role: 'group', 'aria-label': t('选择有错的一行') }, lines.map((line, i) => h('button', {
      key: i, type: 'button', className: 'la-code-line', disabled: locked,
      'aria-pressed': current[0] === i + 1, onClick: () => set([i + 1, current[1]]),
    }, h('span', { className: 'la-line-no' }, String(i + 1).padStart(2, '0')), h('code', null, line)))),
    h('label', { className: 'la-repair' },
      h('span', null, current[0] ? t('修复第 {line} 行', { line: current[0] }) : t('先定位问题，再写出修正')),
      h('textarea', { className: 'la-reason', 'aria-label': `${props.prompt ?? t('找茬')}：修正`, value: current[1] ?? '', readOnly: locked,
        placeholder: props.placeholder ?? t('这行应该怎么改？'), onChange: (event) => set([current[0], event.target.value]) })))
}

function OrderSteps({ props }) {
  useUiLocale()
  const items = props.items ?? []
  const [value, set, locked] = useQuizField(props.prompt)
  // Null placeholders keep a partly assembled path from counting as a complete answer.
  const chosen = (Array.isArray(value) ? value : []).filter((i) => Number.isInteger(i) && i >= 0 && i < items.length)
  const commit = (next) => set([...next, ...Array(Math.max(0, items.length - next.length)).fill(null)])
  useQuizLabel(props.prompt, (v) => v.map((i, n) => `${n + 1}. ${items[i]}`).join(' → '))
  return h('div', null,
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt }), h('small', null, `${chosen.length} / ${items.length}`)),
    h('ol', { className: 'la-step-path', 'aria-label': t('你排列的步骤'), 'aria-live': 'polite' },
      chosen.length ? chosen.map((i, n) => h('li', { key: i }, h('b', null, n + 1), items[i])) : h('li', { className: 'la-muted' }, t('依次点选，拼出你的路径'))),
    h('div', { className: 'la-step-pool', role: 'group', 'aria-label': t('待排列步骤') }, items.map((item, i) => h('button', {
      key: i, type: 'button', className: 'la-step', disabled: locked || chosen.includes(i), 'aria-pressed': chosen.includes(i),
      onClick: () => { if (!chosen.includes(i)) commit([...chosen, i]) },
    }, h('span', { className: 'la-line-no' }, chosen.includes(i) ? '✓' : '＋'), h('span', null, item)))),
    h('div', { className: 'la-step-tools' },
      h('button', { type: 'button', className: 'la-bin', disabled: locked || !chosen.length, onClick: () => commit(chosen.slice(0, -1)) }, t('撤销上一步')),
      h('button', { type: 'button', className: 'la-bin', disabled: locked || !chosen.length, onClick: () => commit([]) }, t('重新排列'))))
}

function Rewrite({ props }) {
  useUiLocale()
  const [value, set, locked] = useQuizField(props.prompt)
  useQuizLabel(props.prompt, (v) => v.trim())
  return h('div', null,
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt })),
    h(QuestionText, { className: 'la-bubble', text: `“${props.original ?? ''}”` }),
    h('textarea', {
      className: 'la-reason', 'aria-label': props.prompt, value: value ?? '', readOnly: locked, placeholder: props.placeholder ?? t('换成你自己的话'),
      onChange: (event) => set(event.target.value),
    }))
}

function Examples({ props }) {
  useUiLocale()
  const slots = props.slots ?? []
  const [value, set, locked] = useQuizField(props.prompt)
  useQuizLabel(props.prompt, (v) => slots.map((slot, i) => `${slot}：${(v[i] ?? '').trim()}`).join('；'))
  const current = value ?? slots.map(() => '')
  return h('div', null,
    h('p', { className: 'la-q' }, h(InlineText, { text: props.prompt })),
    h('div', { className: 'la-slots' }, slots.map((slot, i) => h('label', { key: i, className: 'la-slot' },
      h('div', { className: 'la-slot-name' }, slot),
      h('textarea', {
        className: 'la-reason', value: current[i] ?? '', readOnly: locked, placeholder: t('你自己想的例子'),
        onChange: (event) => set(current.map((x, j) => (j === i ? event.target.value : x))),
      })))))
}

/** How a field's value reads in the 【作答】 message. */
function useQuizLabel(key, format) {
  const label = react.useContext(QuizContext)?.label
  const ref = react.useRef(format)
  ref.current = format
  react.useEffect(() => label?.(key, (v) => ref.current(v)), [label, key])
}

const RENDERERS = {
  Quiz: QuizRoot, Scene, Boss, Pick: Choice, Card: () => null, Choice, Slider, Sorter, Rewrite, Examples, SpotError, OrderSteps, Reason,
  ...createPlayRenderers({ useField: useQuizField, useLabel: useQuizLabel }),
}
// The host and browser share OpenUI's parser. The quiz schema is a flat
// body of known components, with data-only children such as Pick's cards.
// No general-purpose action runtime or second form store is needed.
function QuizProgram({ response, components, isStreaming, fallback }) {
  const parser = react.useMemo(() => createStreamingParser(schema.jsonSchema, schema.root), [])
  const root = react.useMemo(() => {
    if (!response) return null
    try {
      const { root, meta } = parser.set(response, !isStreaming)
      if (!isStreaming && (meta.incomplete || meta.unresolved.length || meta.errors.some(e => e.severity !== 'warning'))) return null
      if (root?.typeName !== schema.root || !Array.isArray(root.props?.body)) return null
      return root
    } catch { return null }
  }, [parser, response, isStreaming])
  if (!root) return isStreaming ? null : fallback
  const renderNode = (nodes) => nodes.map(({ typeName, props }, key) => {
    if (!Object.hasOwn(components, typeName) || typeName === schema.root) return null
    return h(components[typeName], { props, key })
  })
  return h(components.Quiz, { props: root.props, renderNode })
}

class Fallback extends react.Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/**
 * One quiz view. `answers`, `status` and `onAction` are owned by the caller; this
 * component never persists, sends or grades. Without `onAction` the card still shows
 * the question but cannot submit.
 */
export function Exercise({ view, answers = {}, onChange, confidence = null, onConfidenceChange, status = {}, onAction, isStreaming = false, helpDemo = null }) {
  useUiLocale()
  const [fields, setFields] = react.useState([])
  const labels = react.useRef(new Map())
  const answersRef = react.useRef(answers)
  answersRef.current = answers

  const closed = status.closed ?? null
  const hints = status.hints ?? 0
  const pending = Boolean(status.pending)
  const error = status.error ?? null
  const canSend = status.canSend !== false
  const readOnly = Boolean(status.readOnly)
  const blocked = status.blocked ?? (readOnly || !onChange ? t('这里不能作答') : t('现在不能提交'))
  const answerText = status.answerText ?? null
  const locked = readOnly || !onChange || isStreaming || closed !== null || Boolean(status.sending)

  const register = react.useCallback((key, complete) => {
    setFields((list) => {
      const index = list.findIndex((field) => field.key === key)
      if (index < 0) return [...list, { key, complete }]
      if (list[index].complete === complete) return list
      const next = list.slice()
      next[index] = { key, complete }
      return next
    })
    return () => setFields((list) => list.filter((field) => field.key !== key))
  }, [])

  const label = react.useCallback((key, format) => {
    labels.current.set(key, format)
    return () => labels.current.delete(key)
  }, [])

  const set = (key, value) => {
    if (locked) return
    const next = { ...answersRef.current, [key]: value }
    answersRef.current = next
    onChange?.(next)
  }

  const isComplete = () => fields.length > 0 && fields.every((field) => fieldComplete(field, answersRef.current[field.key]))
  const canAct = () => !locked && canSend && typeof onAction === 'function'
  const canSetConfidence = !locked && typeof onConfidenceChange === 'function'

  const quiz = react.useMemo(() => ({
    id: view?.id,
    sources: view?.sources,
    retry: view?.retry,
    purpose: view?.purpose,
    isStreaming,
    answers,
    locked,
    closed,
    hints,
    pending,
    error,
    answerText,
    grading: status.grading,
    confidence,
    canSend,
    canStashDraft: Boolean(status.canStashDraft),
    hasStashedDraft: Boolean(status.hasStashedDraft),
    canRestoreDraft: status.canRestoreDraft !== false,
    compact: Boolean(status.compact),
    readOnly,
    helpDemo,
    demoReady: Boolean(status.demoReady),
    actionable: canAct(),
    canSetConfidence,
    blocked,
    fields,
    register,
    label,
    set,
    setConfidence: (value) => {
      if (locked || !onConfidenceChange) return
      onConfidenceChange(value)
    },
    submit: (title) => {
      if (!canAct() || !isComplete()) return
      const current = answersRef.current
      onAction({
        type: 'submit',
        title,
        answers: fields.map(({ key }) => ({ prompt: key, value: labels.current.get(key)?.(current[key]) ?? current[key] })),
        confidence,
      })
    },
    hint: (title) => {
      if (!canAct()) return
      onAction({ type: 'hint', title })
    },
    help: (kind, title) => {
      if (!canAct() || !['term', 'approach', 'demo', 'reveal'].includes(kind) || (kind === 'demo' && !helpDemo)) return
      onAction({ type: 'help', kind, title })
    },
    demoAction: (title, event) => {
      if (locked) return
      onAction?.({ type: 'demo', title, event })
    },
    close: (how, title) => {
      if (!canAct()) return
      onAction({ type: how, title })
    },
    stashDraft: () => { if (!locked && status.canStashDraft) onAction?.({ type: 'stash-draft' }) },
    restoreDraft: () => { if (status.hasStashedDraft && status.canRestoreDraft !== false) onAction?.({ type: 'restore-draft' }) },
  }), [view?.id, view?.sources, view?.retry, view?.purpose, isStreaming, answers, locked, closed, hints, pending, error, answerText, status.grading, confidence, canSend, status.canStashDraft, status.hasStashedDraft, status.canRestoreDraft, status.compact, readOnly, blocked, fields, register, onChange, onAction, onConfidenceChange, helpDemo, status.demoReady])

  const fallback = h('div', { className: 'la-card' }, status.grading, h('p', { className: 'la-title' }, view?.purpose === 'practice' ? t('理解练习') : t('验证题')), h(QuestionText, { text: view?.question }))
  return h(Fallback, { key: isStreaming ? 'preview' : view?.id, fallback },
    h(QuizContext.Provider, { value: quiz },
      isStreaming ? h('div', { className: 'la-row', role: 'status' }, t('正在生成互动题…')) : null,
      h(QuizProgram, { response: view?.ui, components: RENDERERS, isStreaming, fallback })))
}

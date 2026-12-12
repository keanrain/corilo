/**
 * Interactive exercises: the tutor arranges reviewed teaching cases, or the examiner writes a verification question in OpenUI Lang
 * (its 【互动】 block, guided by the language section below), the tutor passes it to
 * `quiz_show`, and the Web half draws it in the learning sidebar. The learner's
 * answer comes back as an ordinary message starting with 「【作答】」, so grading
 * follows the same verification flow as a typed answer. Clients without the card see the
 * plain question that rides along as the fallback.
 */
import { validateDemo } from '../quiz/demo.js'
import { randomBytes } from 'node:crypto'
import { quizLibrary } from '../quiz/library.js'
import { checkQuiz } from '../quiz/program.js'
export { checkQuiz, quizText } from '../quiz/program.js'
import { marker } from './render.js'
import { validateSources } from './ingest.js'
import { loadRetry, sameQuestion } from './retry.js'
import { HELP_PREFIX } from '../quiz/answer.js'
import { consumeShownQuestion, examinerCandidate, examinerQuestion, matchingCandidate, rememberShownQuestion } from './question-pool.js'
export { HELP_PREFIX }

export const ANSWER_PREFIX = '【作答】'
/** Messages the card's control row sends besides an answer: ask for a hint, change the pace, take a break. */
export const HINT_PREFIX = '【求提示】'
export const PACE_PREFIX = '【换题】'
export const BREAK_PREFIX = '【歇一会儿】'

// Keep the actual argument order from the OpenUI schema. Only the examiner
// needs these instructions, so build the fixed section once on first use.
let language
export function quizLanguageSection() {
  if (language) return language
  const { components, root } = quizLibrary().toSpec()
  const common = ['Scene', 'Choice', 'SpotError', 'Counterexample', 'TransferTask', 'Reason']
  const extra = Object.keys(components).filter((name) => name !== root && !common.includes(name))
  const signatures = (names) => names.map((name) => components[name].signature).join('\n')

  language = `## 互动题（【互动】）

出题时在【互动】后给一个 \`\`\`openui-lang 代码块。首行 root = Quiz("标题", "题型", [内容块], 难度)，题型和难度照抄【题型】和【难度】。每行一条赋值，可内联或引用后续行定义的变量，所有变量必须从 root 可达。按位置传参，末尾带 ? 的参数可省。字符串用双引号，内部引号和换行用反斜线转义。

## 默认动作
每题只选一个主要作答组件。需要背景时先放 Scene，条件分行列出。问题写在 prompt，标题、提示、候选顺序和排版都不能泄露标准答案。
- 预测或判断用 Choice，给 2～5 个选项。
- 找错用 SpotError，在至少两行中留一处错误供修正。找反例用 Counterexample，给至少两个案例，恰有一个推翻说法。
- 迁移用 TransferTask，写清新场景、目标和必要约束。
- 一句话说明或独立回忆用 Reason。其他题仅在确需依据且组件未收集时追加 Reason。
${signatures(common)}

## 按需选用
用户指定或任务需要时再用。每个 prompt 唯一，所有候选和槽位非空。分组先打乱，Slider 须 min < max、step > 0，正确值避开端点与正中。
OrderSteps 打乱 3～5 个先后唯一的步骤。先进先出题给定入队顺序和已完成任务，只排剩余出队事件。
MinimalChange 至少两条条件，每条一个可改量，区分容量、占用和忙闲。DualPredict 两局只改一个因素，至少两个共用选项。两者与反例、迁移组件均自带理由。
${signatures(extra)}

## Examples
root = Quiz("加印一册", "scenario", [scene, decision], 2)
scene = Scene("印厂已支付固定开机费。加印一册能多收 16 元，新增成本 12 元。")
decision = Choice("只考虑净收益，要加印吗？", ["加印", "不加印"])`
  return language
}

/** Normalize a copied fence or a bare Quiz expression before the usual validation. */
function unfence(ui) {
  const m = /```[\w-]*\n([\s\S]*?)```/.exec(ui)
  const program = (m ? m[1] : ui).trim()
  return /^Quiz\s*\(/.test(program) ? `root = ${program}` : program
}

// A standalone interactive question is the whole response. Preserve the
// tutor's final message when this turn also contains other work or cards.
function standaloneQuiz(exec) {
  const session = exec?.agent?.session
  if (!exec?.concludeTurn || exec.parent || !exec.callId || !session?.eventAt) return false
  let found = false
  for (let i = session.seq - 1; i >= 0; i--) {
    const event = session.eventAt(i)
    if (event?.type === 'turn/start') return found
    if (event?.type === 'turn/end') return false
    if (event?.type === 'tool/call' && event.data.callId !== exec.callId) return false
    if (event?.type !== 'assistant/message') continue
    const content = event.data.message?.content ?? event.data.content
    if (found || !Array.isArray(content)) return false
    const calls = content.filter(block => block.type === 'tool-call')
    if (calls.length !== 1 || calls[0].name !== 'quiz_show' || calls[0].id !== exec.callId) return false
    found = true
  }
  return false
}

export const quizShowTool = {
  name: 'quiz_show',
  description: '展示一道题。正式出题用 examinerPrompt 直接委托独立考官并展示。已预出题用 examinerRef 或原样传【互动】和【题目】。理解练习用 purpose="practice"，仅用已核对的材料，不记成绩。简短澄清与本人归纳留在聊天。成功后等作答。直接出题失败用 examiner 单独核对，其他卡片失败可发完整文字题，重赛卡失败只作练习。',
  parameters: {
    examinerPrompt: { type: 'string', description: '现在要出一道正式互动题时传给独立考官的任务。含目标、规律、已见情境、题型和难度。可附 sources、retryOf。无需先调 examiner。' },
    reasoningEffort: { type: 'string', enum: ['low', 'high'], description: '仅用于 examinerPrompt。默认 low，复杂推演可用 high。' },
    examinerRef: { type: 'string', description: '考官本会话返回的一次性题目引用。自动沿用题面、卡片和来源。' },
    ui: { type: 'string', description: '以 root = Quiz(...) 开头；正式验证原样传考官【互动】，理解练习可编排已核对案例。题干按背景、已知条件分短段，条件用换行 - 列表；支持少量 **重点** 和 `术语`，所有候选格式一致，不暗示答案' },
    question: { type: 'string', description: '完整文字题面：正式验证沿用考官【题目】，理解练习写全案例、条件和问题' },
    purpose: { type: 'string', enum: ['practice', 'verify'], description: 'practice：讲解、诊断或归纳阶段的案例理解练习，提交后反馈和追问，不记掌握度；verify：正式验证（默认），按 verify-and-review 判题记录' },
    helpDemo: { type: 'json', description: '可选的独立理解补给，不含原题答案。配置 {kind:"state-machine", title, scope, initial:状态id, inputs:[{id,label,type:"number",min,max,step,initial}或{id,label,type:"toggle",initial:布尔}], states:[{id,label,output}], transitions:[{from,to,label,when:[{input:输入id,op:"eq|ne|lt|lte|gt|gte",value:数字或布尔}]}]}。每步仅执行唯一满足全部条件的转移；多个匹配不推进。不支持脚本。兼容旧 execution-waiting 字符串。' },
    retryOf: { type: 'string', description: '错题重赛时传原 verification_record 的 id；只可重赛当前课程的 wrong/partial 记录' },
    sources: { type: 'array', items: { type: 'string' }, description: '只传实际来源字段中的教材块 id（materialId#n）或已核对的 URL；无来源时省略，例子 id 不能当教材块 id，不含标准答案或原文' },
  },
  async execute(args, exec, examiner) {
    const purpose = args.purpose ?? 'verify'
    if (!['practice', 'verify'].includes(purpose)) throw new Error('Unknown quiz purpose')
    if (purpose === 'practice' && args.retryOf) throw new Error('理解练习不关联正式重赛记录；补救后另出新的验证题再重赛')
    const sessionId = exec?.agent?.session?.id
    const direct = args.examinerPrompt !== undefined
    let candidate
    if (direct) {
      if (!sessionId || !examiner?.generate) throw new Error('独立考官不可用，不能直接出题。')
      if (purpose !== 'verify' || args.examinerRef != null || args.ui != null || args.question != null ||
          typeof args.examinerPrompt !== 'string' || !args.examinerPrompt.trim()) {
        throw new Error('examinerPrompt 仅用于正式验证，不可同时提供题面、卡片或引用。')
      }
      if (args.retryOf) await loadRetry(exec.agent.session.header.cwd, args.retryOf)
      const generated = await examiner.generate({
        description: '生成验证题', prompt: args.examinerPrompt, sources: args.sources, reasoningEffort: args.reasoningEffort,
      }, exec)
      candidate = generated && examinerQuestion(generated.text, generated.sources)
      if (!candidate?.ref || /【(?:标准答案|判分要点|提示|判定)】|<!--/u.test(candidate.question + candidate.ui)) {
        throw new Error('考官未返回完整可展示的互动题。未展示，请用 examiner 单独核对题面。')
      }
      args = { ...args, question: candidate.question, ui: candidate.ui, sources: candidate.sources }
    } else if (args.examinerRef !== undefined) {
      candidate = examinerCandidate(sessionId, args.examinerRef)
      if (!candidate) throw new Error('考官引用过期或已使用，请改用完整题面和互动内容。')
      if (purpose !== 'verify' || args.question != null || args.ui != null || args.sources != null) {
        throw new Error('考官引用限正式验证，自动沿用原题、卡片和来源，不允许覆盖。')
      }
      args = { ...args, question: candidate.question, ui: candidate.ui, sources: candidate.sources }
    }
    if (!args.question?.trim() || !args.ui?.trim()) throw new Error('请传 examinerRef 或完整的 question 和 ui。')
    const ui = unfence(String(args.ui ?? ''))
    if (!candidate && purpose === 'verify') candidate = matchingCandidate(sessionId, args.question, ui, args.sources ?? [])
    const problems = checkQuiz(ui, candidate?.questionType)
    if (direct && problems.length) throw new Error('互动题校验失败，未展示。请用 examiner 单独核对。')
    if (problems.length) throw new Error(`互动题无法显示：${problems.join('；')}。请改用文字把【题目】发给学习者。`)
    const cwd = exec?.agent?.session?.header.cwd ?? process.cwd()
    const retry = args.retryOf ? await loadRetry(cwd, args.retryOf) : undefined
    const question = String(args.question ?? '').trim()
    if (retry && sameQuestion(question, retry.question)) throw new Error('A retry must use a new situation or question, rather than repeat the original question')
    const sources = await validateSources(cwd, args.sources)
    const id = `q-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
    const helpDemo = validateDemo(args.helpDemo)
    exec?.signal?.throwIfAborted()
    if (direct) {
      rememberShownQuestion(sessionId, candidate, { id, ui })
      if (standaloneQuiz(exec)) exec.concludeTurn()
    } else {
      const used = consumeShownQuestion(sessionId, question, { id, ui, ref: candidate?.ref })
      if (candidate && !used) throw new Error('考官引用已失效，未展示。')
    }
    const followup = purpose === 'practice'
      ? '本题是理解练习：收到作答后围绕观察依据反馈或追问，继续原来的讲解或归纳；不调用 verification_record，不自动转入正式验证。'
      : '收到作答后按 verify-and-review 调用 verification_record，由宿主核验并独立判题记录，无需另调 examiner 判题。'
    const shortcut = candidate ? '正式判题传 questionType="' + candidate.questionType + '"，可用 quizId="' + id + '" 代替 question，自动沿用来源。' : ''
    return `已向学习者展示互动题 ${id}。学习者在卡片里作答后，会发来以「${ANSWER_PREFIX}」开头的消息；现在结束本轮，不要再重复题目。${followup}${shortcut}
卡片上还有控制按钮：「${HINT_PREFIX}」要一级提示（题还开着），「${HELP_PREFIX}」请求补充说明。直接讲要完整示范，原题停止判分。其余求助只给需要的一步，保留原题并计辅助，「${PACE_PREFIX}」嫌太简单或太难、要换一道，「${BREAK_PREFIX}」想停下来。

${marker({ view: 'quiz', id, ui, question, sources, ...(purpose === 'practice' ? { purpose } : {}), ...(helpDemo ? { helpDemo } : {}), ...(retry ? { retry: { id: retry.id, question: retry.question, answer: retry.answer, kpId: retry.kpId, modelId: retry.modelId, factId: retry.factId } } : {}) })}`
  },
}

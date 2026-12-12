// Shared by host evidence replay and the card. Never infer intent from a quiz
// title, an option, a quoted word or the mere presence of “提示” in an answer.
export const HELP_PREFIX = '【学习补给】'

const reveal = /^(?:直接(?:给我)?(?:讲(?:解|这道?题)?|说|告诉我)|(?:直接)?(?:说|讲|告诉我|给[出我]?|看|揭晓)(?:完整|正确)?(?:答案|解法|解答))$/u
const hint = /^(?:(?:给我?|求|看|要|需要)(?:一?[个些点])?(?:方向|提示|思路|关键步骤)|提示我?|关键步骤|这个词不懂)$/u
const stuck = /^(?:(?:我(?:还|也)?)?(?:卡住了?|没看懂|不懂|不知道|不会做)|我不会)(?:这道?题|这个(?:词|概念)|题意|从哪里?开始)?$/u
const decline = /^我?(?:别|不要|不用|不想?|不需要)(?:直接)?(?:讲解?|说|(?:讲|说|给我?|告诉我|看)?(?:答案|解法|提示|关键步骤))$/u
const pause = /^(?:我?(?:再|先)?(?:自己)?(?:再|先)?(?:想想?|试试|想一想|试一试)|等一等|等等|到这里|歇一会儿?|暂停|换题|换一道题?)$/u

export function classifyHelp(text) {
  const message = text.trim()
  if (message.startsWith(HELP_PREFIX)) return message.startsWith(HELP_PREFIX + '直接讲') ? 'reveal' : 'hint'
  if (message.startsWith('【求提示】')) return 'hint'
  if (/^(?:【|\[SCHEDULE REMINDER BATCH\]|<system-reminder>|Current runtime context\.)/u.test(message)) return

  let intent
  for (const part of message.split(/[，,。.！？!?；;\n]/u)) {
    const phrase = part.trim().toLowerCase().replace(/^(?:please |can you |could you )| please$/gu, '')
    const request = phrase.replace(/\s+/gu, '')
      .replace(/^(?:这道?题)?(?:请你?|麻烦你?|能不能|能|可以|我?想要?|让我)?(?:先|再|就|只|还是)?/u, '')
      .replace(/(?:一下)?(?:可以吗|好吗|行吗|吗|吧|啊|呢)?$/u, '')
    if (reveal.test(request) || /^(?:just )?(?:explain(?: it| this)?|(?:show|tell|give) me the (?:answer|solution))$/u.test(phrase)) return 'reveal'
    if (hint.test(request) || stuck.test(request) || /^(?:(?:give me )?a hint|hint|show me the key steps)$/u.test(phrase)) intent = 'hint'
    // “先别讲，给个方向” requests help but keeps the problem open.
    if (decline.test(request) || pause.test(request) ||
      /^(?:(?:do not|don['’]t) (?:tell|show) me(?: the answer)?|let me (?:think|try)|no hints?)$/u.test(phrase)) intent ??= 'wait'
  }
  return intent
}

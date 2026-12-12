"""Pinned DSH Web teaching flow, real client/host/tools, local scripted mock model."""
import json, os, pathlib, re, shutil, socket, sqlite3, subprocess, tempfile, time
from playwright.sync_api import sync_playwright, expect
ROOT = pathlib.Path(__file__).resolve().parents[2]
DSH = os.environ.get('LEARN_ANYTHING_DSH') or str(ROOT.parents[1]/'plugins/notes/node_modules/@deepseek-ai/dsh/lib/bin.js')
assert pathlib.Path(DSH).is_file(), 'Set LEARN_ANYTHING_DSH to pinned DSH lib/bin.js'
assert json.loads((pathlib.Path(DSH).resolve().parents[1]/'package.json').read_text())['version'] == json.loads((ROOT/'package.json').read_text())['engines']['dsh']
with_decision = os.environ.get('FLOW_DECISION') == '1'
with_topics = os.environ.get('FLOW_TOPICS') == '1'
superagent = ROOT.parent/'superagent'
question = '一台自动售货机已付固定月租。新增一批饮料收入 90 元，新增进货电费 60 元。只考虑本批净收益，是否追加？说明理由。'
reveal_question = '多印一本书能多收 15 元，新增纸张和印刷成本共 18 元。要多印吗？'
config = {
 'plan':[{'name':'course_save','args':{'goal':'Native tutor flow','status':'planning','chapters':[{'title':'决策','kps':[{'id':'margin','title':'增量决策','kind':'knowledge'}]}]}}],
 'learn':[{'name':'kp_define_models','args':{'kpId':'margin','models':[{'id':'map','type':'associative','input':'新增收入与成本','output':'是否追加','reference':'新增收入大于新增成本时追加；固定沉没支出不计入。'}]}},{'name':'diagnosis_record','args':{'kpId':'margin','modelId':'map','findings':[{'type':'upper-layer-loss','evidence':'用户尚未归纳规则'}],'prescription':['用新增收益与新增成本的对比说明规则']}},{'name':'kp_set_phase','args':{'kpId':'margin','modelId':'map','phase':'build','reason':'诊断后继承规则'}},{'name':'kp_get','args':{'kpId':'margin'}}],
 'quiz':[{'name':'kp_set_phase','args':{'kpId':'margin','modelId':'map','phase':'verify','reason':'用户已直接归纳规则'}},{'name':'quiz_show','args':{'question':question,'ui':'root = Quiz("新增一批饮料", "scenario", [Scene('+json.dumps(question,ensure_ascii=False)+'), Reason("你的方案与理由")])'}}],
 'grade':[{'name':'verification_record','args':{'kpId':'margin','modelId':'map','question':question,'questionType':'scenario'}},{'name':'progress_get','args':{}}],
 'lab':[{'name':'sql_lab','args':{'action':'open'}}],
 'labCheck':[{'name':'sql_lab','args':{'action':'check'}}],
 'finalTask':[{'name':'learn_status','args':{}}],
 'review':[{'name':'review_due','args':{}}],
 'quiz4':[{'name':'quiz_show','args':{'question':reveal_question,'ui':'root = Quiz("加印决策", "scenario", [Scene('+json.dumps(reveal_question,ensure_ascii=False)+'), Reason("你的方案与理由")])'}}],
}
questions=[question,'有人说：已付月租越高，就越应追加亏损的一批货。这个判据对吗？为什么？','换一种说法解释：为什么选择追加生产时，要比较因这一步而变化的收入与支出？']
missed='加急配送多收 9 元，另付骑手 12 元。是否接单？'
questions.extend([None, None, missed])
config['questions']=questions
config['quiz5']=[{'name':'quiz_show','args':{'question':missed,'ui':'root = Quiz("加急配送", "scenario", [Scene("'+missed+'"), Reason("你的方案与理由")])'}}]
config['grade5']=[{'name':'verification_record','args':{'kpId':'margin','modelId':'map','question':missed,'questionType':'scenario'}}]
config['retry']=[{'name':'mistakes_get','args':{}}]
config['quiz0']=config.pop('quiz')
config['grade0']=config.pop('grade')
# A confident error returns this model to assess. Revisit the missing cost
# using the original answer before presenting an independent new situation.
config['quiz5'].insert(0,config['quiz0'][0])
config['retry'].extend([
 {'name':'diagnosis_record','args':{'kpId':'margin','modelId':'map','findings':[{'type':'upper-layer-loss','evidence':'只要有收入就接单'}],'prescription':['对照临时雇人的支出和开店收入']}},
 {'name':'kp_set_phase','args':{'kpId':'margin','modelId':'map','phase':'build','reason':'已经对照原答和周末开店的例子'}},
])
for index,kind in [(1,'discriminate-neg'),(2,'rephrase')]:
 ui=('root = Quiz("复诊 '+str(index)+'", "'+kind+'", ['+ ('Choice("这个判据对吗？", ["对", "不对"]), Reason("你的方案与理由")' if index==1 else 'Rewrite("你的方案与理由", "新增决策的判断依据")')+'])')
 config['quiz'+str(index)]=[{'name':'quiz_show','args':{'question':questions[index],'ui':ui}}]
 config['grade'+str(index)]=[{'name':'verification_record','args':{'kpId':'margin','modelId':'map','question':questions[index],'questionType':kind}},{'name':'progress_get','args':{}}]
# The first quiz is generated and displayed through one tutor tool call.
# The second uses an explicit examiner reference to exercise the old path.
# Third card retains the original inline quiz_show and full-text grading path.
config['generated']=[]
for i in range(2):
 steps=config['quiz'+str(i)]
 card=steps.pop()['args']
 args=config['grade'+str(i)][0]['args']
 args.pop('question')
 args['quizId']='FROM_CARD'
 key='新增净收益 30 元，应该追加。' if not i else '不对，固定月租不影响新增成本。'
 config['generated'].append('【题目】'+card['question']+'\n【题型】'+args['questionType']+'\n【难度】1\n【标准答案】'+key+'\n【判分要点】说明固定支出不影响增量决策。\n【互动】'+card['ui'])
 if i==0:
  config['generated'][0]=config['generated'][0].replace('【判分要点】','【判分要点】PRIVATE-DIRECT-RUBRIC ')
  config['retry'].append(steps.pop()) # resume verify after diagnosis
  steps.append({'name':'quiz_show','args':{'examinerPrompt':'FLOW_GENERATE_0'}})
  continue
 steps.extend([{'name':'examiner','args':{'description':'生成验证题','prompt':'FLOW_GENERATE_'+str(i)}},
               {'name':'quiz_show','args':{'examinerRef':'FROM_EXAMINER'}}])
if with_topics:
 config.update({
  'resume':[{'name':'learning_open','args':{'mode':'resume','request_id':'browser-resume'}}],
  'fresh':[{'name':'learning_open','args':{'mode':'fresh','request_id':'browser-fresh'}}],
  'sum':[{'name':'learning_summary','args':{}}],
  'list':[{'name':'learning_topics_list','args':{}}],
  'create':[{'name':'learning_topic_create','args':{'name':'Independent topic','request_id':'create-first'}}],
  'create2':[{'name':'learning_topic_create','args':{'name':'Second independent topic','request_id':'create-second'}}],
  'other':[{'name':'learning_open','args':{'mode':'resume','request_id':'open-first-independent'}}],
  'other2':[{'name':'learning_open','args':{'mode':'resume','request_id':'open-second-independent'}}],
  'migrate':[{'name':'learning_reminder_migrate','args':{}}],
  'quiz3':[{'name':'quiz_show','args':{'question':'旧会话草稿题','ui':'root = Quiz("旧会话草稿题", "scenario", [Scene("草稿练习"), Reason("你的方案与理由")])'}}],
 })
with tempfile.TemporaryDirectory(prefix='tutor-full-web-') as temp:
 base=pathlib.Path(temp); workspace=base/'workspace'; workspace.mkdir()
 database=workspace/'.learn/learner.sqlite'
 def read_document(key):
  connection=sqlite3.connect(database.as_uri()+'?mode=ro',uri=True)
  try:
   row=connection.execute('SELECT payload FROM documents WHERE key=?',(key,)).fetchone()
   return json.loads(row[0]) if row else None
  finally: connection.close()
 def read_verifications():
  connection=sqlite3.connect(database.as_uri()+'?mode=ro',uri=True)
  try: return [json.loads(row[0]) for row in connection.execute('SELECT payload FROM verifications ORDER BY seq')]
  finally: connection.close()
 def move_review_time(reviews):
  # Simulate time only in this disposable fixture, through the actual store API.
  script='import * as store from '+json.dumps((ROOT/'src/host/store.js').as_uri())+'; import {readFileSync} from "node:fs"; const cwd=process.argv[1]; await store.withWorkspaceWrite(cwd,()=>store.writeJson(store.paths(cwd).reviews,JSON.parse(readFileSync(0,"utf8"))));'
  result=subprocess.run(['node','--input-type=module','-e',script,str(workspace)],input=json.dumps(reviews),text=True,capture_output=True)
  assert result.returncode==0,result.stderr

 env=dict(os.environ,DSH_HOME=str(base/'harness'),DSH_AGENTS_HOME=str(base/'agents'),XDG_CONFIG_HOME=str(base/'config'),XDG_DATA_HOME=str(base/'data'),XDG_CACHE_HOME=str(base/'cache'),DSH_PERMISSION_MODE='danger-full-access')
 def cli(args):
  result=subprocess.run(['node',DSH,*args],cwd=base,env=env,capture_output=True,text=True,timeout=120)
  assert result.returncode==0, result.stdout+result.stderr
 cli(['--profile','flow','--from-default-profile','web','--dump-config'])
 cli(['plugin','--profile','flow','add',str(ROOT)])
 if with_topics: cli(['plugin','--profile','flow','add',str(superagent)])
 with socket.socket() as free: free.bind(('127.0.0.1',0)); model_port=free.getsockname()[1]
 (base/'model.json').write_text(json.dumps(config,ensure_ascii=False))
 env.update(DEEPSEEK_API_KEY='sk-synthetic-test',DEEPSEEK_BASE_URL=f'http://127.0.0.1:{model_port}',FLOW_CONFIG=str(base/'model.json'),FLOW_REQUESTS=str(base/'requests.jsonl'),FLOW_MODEL_PORT=str(model_port))
 observer=base/'observer.mjs'
 observer.write_text('''export const inject=['agents','agentPresets','agentDefaultModel']; export function apply(ctx){ (async()=>{ await ctx.get('loader')?.await(); const presets=ctx.get('agentPresets'); const sel=ctx.get('agentDefaultModel').currentSelection(); const {agent}=await ctx.agents.create({sessionId:'tutor-flow',meta:{cwd:process.cwd(),agentPreset:'learn-tutor'},agentOptions:sel,setup:async(a)=>{await presets.mount(a,'learn-tutor')}}); await agent.whenIdle(); agent.followup({role:'user',content:[{type:'text',text:'FLOW_PLAN'}],source:{kind:'user'}}); await agent.whenIdle(); })().catch(console.error); }''')
 if with_decision:
  prefs=base/'learn'; prefs.mkdir()
  (prefs/'preferences.json').write_text(json.dumps({'version':1,'decision':{'enabled':True,'materialRerank':False,'statementCheck':False}}))
  env.update(LEARN_ANYTHING_HOME=str(prefs),FLOW_DECISIONS=str(base/'decision.jsonl'))
  observer.write_text(observer.read_text().replace('export function apply(ctx){', '''import {appendFileSync} from 'node:fs'
export function apply(ctx){
  let calls=0
  ctx.provide('geminiDecisions', { async decide({input, questions}, {signal}) {
    signal.throwIfAborted()
    const data=JSON.parse(input)
    appendFileSync(process.env.FLOW_DECISIONS, JSON.stringify({checks:Object.keys(questions),question:data.visible.question,key:data.expectedOutput})+'\\n')
    return { answers:{card_complete:{noul:.99}, verdict:{choice:'correct',confidence:++calls === 1 ? .98 : .50}, explained_rule:{noul:.98,confidence:.98}, novel:{noul:.96,confidence:.96}} }
  } });
'''))
 if with_topics:
  observer.write_text(observer.read_text()+'''
export async function prepareCoordinator(ctx) {
  await ctx.get('loader')?.await()
  const main = await ctx.get('workspaceRegistry').create(process.env.FLOW_MAIN_CWD, 'Fixture coordinator')
  await ctx.get('sessionController').create({ workspaceId: main.id, agentPreset: 'superagent-coordinator' })
}
''')
  observer.write_text(observer.read_text().replace('export function apply(ctx){', 'export function apply(ctx){ void prepareCoordinator(ctx).catch(console.error);'))
  env['FLOW_MAIN_CWD']=str(base)
 patch=base/'patch.json'
 layers=[{'insert':[{'id':'flow-observer','name':str(observer)}]}]
 if with_topics:
  layers.extend([
   {'id':'learn-anything-ui','config':{'topicsRoot':str(base/'topics'),'existingTopics':[{'name':'Historical topic','cwd':str(workspace),'sessionId':'tutor-flow'}]}},
   {'id':'corilo-superagent','config':{'root':str(base/'superagent')}},
  ])
 patch.write_text(json.dumps(layers))
 with (base/'host.log').open('w') as host_log, (base/'model.log').open('w') as model_log:
  mock=subprocess.Popen(['node',str(ROOT/'test/browser/tutor-flow-model.mjs')],env=env,cwd=workspace,stdout=model_log,stderr=model_log)
  server=None
  try:
   for _ in range(100):
    if 'ready' in (base/'model.log').read_text(): break
    time.sleep(.05)
   server=subprocess.Popen(['node',DSH,'--profile','flow','--patch',str(patch),'--no-open','--port','0'],cwd=workspace,env=env,stdout=host_log,stderr=host_log)
   url=None
   for _ in range(500):
    found=re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)',(base/'host.log').read_text())
    if found and database.exists(): url=found[1]; break
    assert server.poll() is None, (base/'host.log').read_text()
    time.sleep(.1)
   assert url, (base/'host.log').read_text()
   with sync_playwright() as p:
    browser=p.chromium.launch(headless=True,executable_path=shutil.which('chromium') or None)
    page=browser.new_page(viewport={'width':1440,'height':1100}); errors=[]; page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(url); page.wait_for_timeout(1500)
    if page.get_by_role('button',name='Continue',exact=True).count(): page.get_by_role('button',name='Continue',exact=True).click()
    page.get_by_text('Ungrouped',exact=True).click()
    page.get_by_text('Native tutor flow',exact=True).first.click(); page.wait_for_timeout(1500)
    page.get_by_role('button',name='Edit route',exact=True).click()
    page.get_by_text('Set a final task (optional)',exact=True).click()
    page.get_by_role('textbox',name='Final task',exact=True).fill('判断新订单是否值得接受')
    page.get_by_role('textbox',name='Acceptance criteria').fill('列出发生变化的支出\n给出决策')
    with page.expect_response(lambda r:'/api/learn-anything/outline/save' in r.url) as locked:
     page.get_by_role('button',name='Confirm and lock',exact=True).click()
    assert locked.value.status==200, locked.value.text()
    expect(page.get_by_role('button',name='Edit route',exact=True)).to_have_count(0)
    assert read_document('course')['status']=='active'
    assert read_document('course')['acceptanceCriteria']==['列出发生变化的支出','给出决策']
    expect(page.locator('.la-capstone').first).to_contain_text('判断新订单是否值得接受')
    def send(text):
     editor=page.locator('[contenteditable=true]').first
     editor.fill(text); editor.press('Enter')
    send('FLOW_LAB：我想用 SQL 统计付费人数。')
    lab=page.locator('.la-lab').first
    expect(lab).to_be_visible(timeout=30000)
    sql=lab.get_by_role('textbox',name='Your SQL')
    run=lab.get_by_role('button',name='Run query')
    expect(run).to_be_disabled()
    expect(lab.locator('tbody tr')).to_have_count(4)
    sql.fill('SELECT * FROM orders')
    run.click()
    expect(lab.get_by_role('status')).to_contain_text('Query not run')
    sql.fill("SELECT COUNT(*) FROM orders WHERE status='paid'")
    sql.press('Control+Enter')
    expect(lab.get_by_role('status')).to_contain_text('Query returned 3 · Paying customers 2')
    expect(lab.get_by_role('status')).to_contain_text('小夏 pays')
    expect(lab.locator('tbody tr')).to_have_count(3)
    # Test the card at narrow width without navigating away from the current Session.
    assert lab.evaluate('''el => {
      const old=el.style.maxWidth
      el.style.maxWidth='320px'
      const fits=el.scrollWidth<=el.clientWidth+1
      el.style.maxWidth=old
      return fits
    }''')
    lab.get_by_role('button',name='Count orders',exact=True).click()
    expect(sql).to_have_value('')
    guest_query="SELECT COUNT(customer_id) FROM orders WHERE status='paid'"
    sql.fill(guest_query)
    run.click()
    expect(lab.get_by_role('status')).to_contain_text('Query returned 2 · Paid orders 3')
    sql.fill("SELECT COUNT(*) FROM orders WHERE status='paid'")
    run.click()
    expect(lab.get_by_role('status')).to_contain_text('All 5 cases passed')
    lab.get_by_role('button',name='Count customers',exact=True).click()
    expect(sql).to_have_value("SELECT COUNT(*) FROM orders WHERE status='paid'")
    expect(lab.get_by_role('status')).to_contain_text('Query returned 3 · Paying customers 2')
    sql.fill('SELECT COUNT(DISTINCT customer_id) FROM orders')
    expect(lab.get_by_role('status')).to_be_empty()
    run.click()
    expect(lab.get_by_role('status')).to_contain_text('小林 cancels')
    fixed="SELECT COUNT(DISTINCT customer_id) FROM orders WHERE status='paid'"
    sql.fill(fixed)
    run.click()
    expect(lab.get_by_role('status')).to_contain_text('All 5 cases passed')
    assert not read_verifications()
    assert fixed not in (base/'requests.jsonl').read_text()
    composer=page.locator('[contenteditable=true]').first
    def clear_draft():
     # Dispatch editing events through the native contenteditable composer.
     composer.press('ControlOrMeta+a')
     composer.press('Backspace')
     expect(composer).to_have_text('')
    composer.fill('unsent draft')
    expect(lab.get_by_role('button',name='Send to tutor')).to_have_count(0)
    clear_draft()
    lab.get_by_role('button',name='Send to tutor').click()
    shared=page.locator('.la-lab').nth(1)
    expect(shared.get_by_role('status')).to_contain_text('All 5 cases passed',timeout=30000)
    expect(shared.get_by_role('textbox')).to_have_value(fixed)
    assert guest_query not in (base/'requests.jsonl').read_text()
    assert not read_verifications()
    send('FLOW_LEARN：请教我这个知识点，我还没有归纳规则。')
    expect(page.get_by_role('button',name='Edit my understanding',exact=True)).to_be_visible(timeout=30000)
    page.get_by_role('button',name='Edit my understanding',exact=True).click()
    page.get_by_label('Your explanation',exact=True).fill('我的规则：新增收入大于新增成本就追加，已经付掉的固定费用不参与比较。')
    page.get_by_label('Personal notes',exact=True).fill('通过真实 DSH 页面编辑的笔记')
    with page.expect_response(lambda r:'/api/learn-anything/target/save' in r.url) as saved:
     page.get_by_role('button',name='Save notes',exact=True).click()
    assert saved.value.status==200, saved.value.text()
    expect(page.get_by_role('button',name='Save notes',exact=True)).to_have_count(0)
    kp=read_document('kp/margin')
    assert kp['models'][0]['targetMap']['annotation']=='通过真实 DSH 页面编辑的笔记'
    assert not read_verifications()
    assert not (workspace/'.learn/course.json').exists(), 'new workspaces must not write legacy mirrors'
    # Request a solution through the real composer. Replay must survive clearing
    # the plugin's draft cache, and a fresh scenario must still be answerable.
    send('FLOW_QUIZ_4')
    quiz=page.locator('.la-quiz').last
    expect(quiz.get_by_role('heading',name='加印决策',exact=True)).to_be_visible(timeout=30000)
    quiz.get_by_role('button',name='Need help?',exact=True).click()
    quiz.get_by_role('button',name='Show me the solution',exact=True).click()
    expect(page.get_by_text('多印一本会少赚 3 元。',exact=False)).to_be_visible(timeout=30000)
    expect(quiz.locator('.la-done')).to_contain_text('Solution requested')
    assert not read_verifications()
    page.evaluate("Object.keys(localStorage).filter(key => key.startsWith('learn-anything:quiz:')).forEach(key => localStorage.removeItem(key))")
    page.reload()
    entry=page.locator('.la-task-entry').filter(has_text=reveal_question)
    expect(entry).to_be_visible(timeout=30000)
    entry.click()
    expect(quiz.locator('.la-done')).to_contain_text('Solution requested')
    expect(quiz.get_by_role('button',name='Submit answer',exact=True)).to_have_count(0)
    assert not read_verifications()
    send('FLOW_QUIZ_5')
    expect(quiz.get_by_role('heading',name='加急配送',exact=True)).to_be_visible(timeout=30000)
    quiz.get_by_label('你的方案与理由',exact=True).fill('只要有收入就接单')
    quiz.get_by_role('button',name='Confident',exact=True).click()
    quiz.get_by_role('button',name='Submit answer',exact=True).click()
    expect(page.get_by_text('grade5 完成。',exact=False)).to_be_visible(timeout=30000)
    wrong,=read_verifications()
    assert read_document('kp/margin')['models'][0]['phase']=='assess'
    assert wrong['verdict']=='wrong' and wrong['confidence']=='sure'
    assert wrong['correction']['rule']=='比较这一步带来的收益和支出。'
    def switch(label):
     menu=page.locator('.la-learning .la-stage-bar')
     menu.locator('summary').first.click()
     menu.get_by_role('button',name=label,exact=True).click()
     expect(menu.get_by_role('navigation')).to_be_hidden()
    switch('Route')
    route=page.locator('.la-learning .la-outline')
    expect(route.get_by_role('button',name='Try the final task')).to_be_visible()
    route.get_by_role('button',name='增量决策',exact=True).click()
    ledger=page.locator('.la-learning .la-ledger')
    for text in ['Confident mistake','Needs review','只要有收入就接单',*wrong['correction'].values()]:
     expect(ledger).to_contain_text(text)
    expect(ledger).not_to_contain_text('应拒绝这次加急配送')
    expect(ledger).not_to_contain_text('遗漏了临时配送的支出')
    with page.expect_response(lambda r:'/api/learn-anything/target/export' in r.url) as exported:
     page.locator('.la-learning .la-target').get_by_role('button',name=re.compile('Markdown')).click()
    note=exported.value.json()['value']['markdown']
    assert '误区账本' in note and '只要有收入就接单' in note and wrong['correction']['rule'] in note
    assert '应拒绝这次加急配送' not in note
    retry=ledger.get_by_role('button',name='Retry with a new question')
    expect(retry).to_be_enabled()
    composer.fill('keep this draft')
    expect(retry).to_be_disabled()
    clear_draft()
    expect(retry).to_be_enabled()
    retry.click()
    expect(page.get_by_text('retry 完成。',exact=False)).to_be_visible(timeout=30000)
    switch('Practice')
    latencies=[]
    for index in range(3):
     started=time.perf_counter()
     send('FLOW_QUIZ_'+str(index)+'：请用一个新情境验证。')
     quiz=page.locator('.la-quiz').last
     expect(quiz.get_by_role('heading',name='新增一批饮料' if index==0 else '复诊 '+str(index),exact=True)).to_be_visible(timeout=30000)
     first_ms=round((time.perf_counter()-started)*1000)
     if index==0:
      expect(quiz).to_have_css('border-radius','10px')
      expect(quiz).to_have_css('background-color','rgb(255, 255, 255)')
      learning=page.locator('.la-learning')
      nav=learning.get_by_role('navigation',name='Exercise navigation')
      expect(nav.get_by_role('button',name='Next',exact=True)).to_have_count(0)
      nav.get_by_role('button',name='Previous',exact=True).click()
      expect(quiz.get_by_role('heading',name='加急配送',exact=True)).to_be_visible()
      learning.get_by_role('button',name='Return to the current exercise').click()
      expect(quiz.get_by_role('heading',name='新增一批饮料',exact=True)).to_be_visible()
      expect(quiz.locator('.la-conf')).to_have_count(0)
      for width in [280, 320, 390, 420, 768]:
       learning.evaluate('(el,width)=>el.style.width=width+"px"',width)
       assert learning.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
       assert learning.locator('.la-context').evaluate('el=>el.clientHeight<50')
       assert quiz.locator('.la-submit').evaluate('el=>el.clientHeight<48 && el.scrollWidth<=el.clientWidth+1')
      learning.evaluate('el=>el.style.removeProperty("width")')
      page.set_viewport_size({'width':390, 'height':844})
      expect(quiz.get_by_label('你的方案与理由',exact=True)).to_be_in_viewport()
      expect(learning).to_have_attribute('aria-label','Learning workspace')
      assert learning.evaluate('el=>el.getBoundingClientRect().right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1')
      page.set_viewport_size({'width':1440,'height':1100})
      page.emulate_media(color_scheme='dark')
      expect(page.locator('.la-learning')).to_have_css('background-color','rgb(36, 38, 36)')
      expect(quiz).to_have_css('background-color','rgb(25, 27, 26)')
     if index==1: quiz.locator('.la-option').filter(has_text='不对').click()
     quiz.get_by_label('你的方案与理由',exact=True).fill('新增收入大于新增成本，应追加；固定支出不随本次决策变化。')
     if index!=0: quiz.get_by_role('button',name='Confident',exact=True).click()
     if index==0:
      expect(quiz.get_by_role('button',name='Submit answer',exact=True)).to_have_css('color','rgb(8, 8, 7)')
      page.emulate_media(color_scheme='light')
     submitted=time.perf_counter()
     quiz.get_by_role('button',name='Submit answer',exact=True).click()
     expect(page.locator('.la-grading-wait[data-grade="correct"]')).to_be_visible(timeout=30000)
     latencies.append([first_ms,round((time.perf_counter()-submitted)*1000)])
     expect(quiz.locator('.la-done')).to_have_count(0)
     expect(quiz.locator('.la-pre')).not_to_contain_text('提示：0 次')
     expect(quiz.locator('.la-original')).not_to_have_attribute('open','')
     expect(page.get_by_text('grade'+str(index)+' 完成。',exact=False)).to_be_visible(timeout=30000)
     records=read_verifications()
     assert len(records)==index+2, records
     assert records[-1]['evidence']['sessionId']=='tutor-flow'
     assert records[-1]['evidence']['examinerDigest']
     assert (records[-1]['evidence'].get('assessor')=='decision') == (with_decision and index==0),records[-1]['evidence']
     assert records[-1]['verdict']=='correct' and records[-1]['novel']
     if index==0:
      assert not records[-1].get('confidence')
      assert records[-1]['retryOf']==wrong['id']
      switch('My understanding')
      expect(ledger).to_contain_text('Passed independently once')
      expect(retry).to_have_count(0)
      switch('Practice')
    for name in ['course.json','reviews.json','reminder.json','verifications.jsonl','diagnoses.jsonl']:
     assert not (workspace/'.learn'/name).exists(), 'SQLite must remain the sole learner authority'
    assert not (workspace/'.learn/kp').exists(), 'knowledge points belong in SQLite'
    reviews=read_document('reviews')
    assert 'margin/map' in reviews['cards']
    assert read_document('kp/margin')['models'][0]['mastery']=='proficient'
    # Advance only the disposable fixture's due time; production schedules are untouched.
    reviews['cards']['margin/map']['card']['due']='2000-01-01T00:00:00.000Z'
    move_review_time(reviews)
    send('FLOW_REVIEW：现在有哪些到期复习？')
    expect(page.get_by_text('到期复习 1 项：',exact=False)).to_be_visible(timeout=30000)
    before_final=read_verifications()
    switch('Route')
    route.get_by_role('button',name='Try the final task').click()
    expect(page.get_by_text('finalTask 完成。',exact=False)).to_be_visible(timeout=30000)
    assert before_final==read_verifications()
    switch('Practice')
    if with_topics:
     send('FLOW_QUIZ_3')
     quiz=page.locator('.la-quiz').last
     expect(quiz.get_by_role('heading',name='旧会话草稿题',exact=True)).to_be_visible(timeout=30000)
     quiz.get_by_label('你的方案与理由',exact=True).fill('保留在原导师会话的草稿')
     material=workspace/'.learn/materials/synthetic.txt'
     material.parent.mkdir(exist_ok=True)
     material.write_text('source remains in the original workspace')
     original_records=read_verifications()
     original_course=read_document('course')
     original_kp=read_document('kp/margin')
     original_reviews=read_document('reviews')
     host=url.split('/?')[0]
     def master():
      result=page.request.post(host+'/api/corilo-superagent/master/ensure',data={'cwd':str(base)})
      assert result.ok and result.json()['ok'],result.text()
      return result.json()['value']['sessionId']
     def open_main():
      page.get_by_text('Superagent',exact=True).first.click()
      page.get_by_role('button',name='Open Main Session',exact=True).click()
     main_id=master()
     open_main()
     send('FLOW_TOPIC list')
     expect(page.get_by_text('list 完成。',exact=True)).to_be_visible(timeout=30000)
     with sqlite3.connect(base/'topics/topics.sqlite') as registry:
      topic_id=registry.execute('SELECT id FROM topics WHERE name=?',('Historical topic',)).fetchone()[0]
     send('FLOW_TOPIC resume '+topic_id)
     enter=page.get_by_role('button',name='Enter learning',exact=True).last
     expect(enter).to_be_visible(timeout=30000)
     enter.click()
     expect(page.get_by_text('FLOW_REVIEW',exact=False)).to_be_visible()
     expect(page.get_by_label('你的方案与理由',exact=True)).to_have_value('保留在原导师会话的草稿')
     open_main()
     send('FLOW_TOPIC fresh '+topic_id)
     expect(enter).to_be_visible(timeout=30000)
     expect(page.get_by_text('fresh 完成。',exact=True)).to_be_visible(timeout=30000)
     with sqlite3.connect(base/'topics/topics.sqlite') as registry:
      fresh_id=registry.execute('SELECT last_session_id FROM topics WHERE id=?',(topic_id,)).fetchone()[0]
     assert fresh_id != 'tutor-flow'
     enter.click()
     expect(page.get_by_text('FLOW_REVIEW',exact=False)).to_have_count(0)
     expect(page.locator('[data-composer-stat=learn-anything]')).to_be_visible(timeout=15000)
     status=page.request.post(host+'/api/learn-anything/status/read',data={'sessionId':fresh_id}).json()
     assert status['value']['due']==1 and status['value']['mastered']==1,status
     assert read_document('course')==original_course
     assert read_document('kp/margin')==original_kp
     assert read_document('reviews')==original_reviews
     assert read_verifications()==original_records
     assert material.read_text()=='source remains in the original workspace'
     open_main()
     assert master()==main_id
     send('FLOW_TOPIC sum '+topic_id)
     expect(page.get_by_text('1 due for review',exact=False)).to_be_visible(timeout=30000)
     resumed=page.request.post(host+'/api/corilo-superagent/learning/resume',data={'topicId':topic_id,'requestId':'verify-browser-resume','coordinatorSessionId':main_id})
     assert resumed.json()['value']['sessionId']==fresh_id,resumed.text()
     enter.click()
     expect(page.locator('[data-composer-stat=learn-anything]')).to_be_visible(timeout=15000)
     open_main()
     wrong_main=page.request.post(host+'/api/corilo-superagent/learning/resume',data={'topicId':topic_id,'requestId':'wrong-main','coordinatorSessionId':fresh_id})
     assert not wrong_main.json()['ok'],wrong_main.text()
     unauthenticated=browser.new_context()
     try:
      assert unauthenticated.request.post(host+'/api/corilo-superagent/learning/resume',data={'topicId':topic_id,'requestId':'foreign','coordinatorSessionId':main_id}).status==401
     finally: unauthenticated.close()
     send('FLOW_TOPIC create')
     expect(page.get_by_text('create 完成。',exact=True)).to_be_visible(timeout=30000)
     with sqlite3.connect(base/'topics/topics.sqlite') as registry:
      other_dir=pathlib.Path(registry.execute('SELECT cwd FROM topics WHERE name=?',('Independent topic',)).fetchone()[0])
     assert other_dir.is_dir() and other_dir!=workspace and not (other_dir/'.learn').exists()
     send('FLOW_TOPIC create2')
     expect(page.get_by_text('create2 完成。',exact=True)).to_be_visible(timeout=30000)
     with sqlite3.connect(base/'topics/topics.sqlite') as registry:
      first=registry.execute('SELECT id,cwd FROM topics WHERE name=?',('Independent topic',)).fetchone()
      second=registry.execute('SELECT id,cwd FROM topics WHERE name=?',('Second independent topic',)).fetchone()
     assert first[0]!=second[0]
     for command, (new_id,new_cwd) in [('other',first),('other2',second)]:
      assert pathlib.Path(new_cwd)==base/'topics'/new_id
      send(f'FLOW_TOPIC {command} {new_id}')
      expect(page.get_by_text(f'{command} 完成。',exact=True)).to_be_visible(timeout=30000)
      enter.click()
      send('FLOW_PLAN')
      expect(page.get_by_text('plan 完成。',exact=True)).to_be_visible(timeout=30000)
      assert (pathlib.Path(new_cwd)/'.learn/learner.sqlite').is_file()
      open_main()
     def superagent_api(action,args):
      response=page.request.post(host+'/api/corilo-superagent/'+action,data=args)
      assert response.ok,response.text()
      return response.json()
     def review_schedule():
      return [row for row in superagent_api('overview',{})['value']['schedules'] if row['kind']=='daily']
     before=review_schedule()
     assert len(before)==1 and before[0]['targetSessionId']=='tutor-flow'
     send('FLOW_TOPIC migrate '+topic_id)
     expect(page.get_by_text('migrate 完成。',exact=True)).to_be_visible(timeout=30000)
     after=review_schedule()
     assert len(after)==1 and after[0]['id']==before[0]['id'] and after[0]['targetSessionId']==main_id
     assert after[0]['nextRunAt']==before[0]['nextRunAt']
     schedule_id=after[0]['id']
     first_run=superagent_api('schedules/run',{'id':schedule_id})
     assert first_run['ok'],first_run
     second_run=superagent_api('schedules/run',{'id':schedule_id})
     assert not second_run['ok'],second_run
     expect(page.get_by_text('sum 完成。',exact=True)).to_have_count(2,timeout=30000)
     assert superagent_api('schedules/toggle',{'id':schedule_id,'active':False})['ok']
     send('FLOW_TOPIC migrate '+topic_id)
     expect(page.get_by_text('migrate 完成。',exact=True)).to_have_count(2,timeout=30000)
     assert review_schedule()[0]['status']=='paused'
     assert superagent_api('schedules/delete',{'id':schedule_id})['ok']
     send('FLOW_TOPIC migrate '+topic_id)
     expect(page.get_by_text('migrate 完成。',exact=True)).to_have_count(3,timeout=30000)
     assert not review_schedule()
     assert read_document('reviews')==original_reviews
     print('Topic integration passed: main Session, old draft, fresh tutor, persisted progress, due count, and workspace isolation')
    requests=[json.loads(line) for line in (base/'requests.jsonl').read_text().splitlines()]
    failures=[block for request in requests for message in request['messages'] for block in (message['content'] if isinstance(message['content'],list) else []) if block.get('type')=='tool_result' and block.get('is_error')]
    assert not failures, failures
    # Count tutor calls up to the first visible question, excluding the final
    # acknowledgement. Child examiner requests have no FLOW_QUIZ_n marker.
    def quiz_steps(index):
     calls=[]
     for request in requests:
      msgs=request['messages']
      start=next((i for i,m in enumerate(msgs) if m['role']=='user' and ('FLOW_QUIZ_'+str(index)) in str(m['content'])),None)
      if start is None: continue
      calls=[b['name'] for m in msgs[start+1:] if isinstance(m['content'],list) for b in m['content'] if b.get('type')=='tool_use']
      if 'quiz_show' in calls: return calls[:calls.index('quiz_show')+1]
    assert quiz_steps(0)==['quiz_show'], quiz_steps(0)
    # No tutor follow-up just to acknowledge the standalone direct card.
    assert not any(any(b.get('type')=='tool_use' and b['name']=='quiz_show' and b['input'].get('examinerPrompt')
                       for b in msg['content'] if isinstance(b,dict))
                   for r in requests for msg in r['messages'][-2:-1]
                   if msg['role']=='assistant' and '【作答】' not in str(r['messages'][-1]['content']))
    assert quiz_steps(1)==['examiner','quiz_show'], quiz_steps(1)
    assert all('PRIVATE-DIRECT-RUBRIC' not in json.dumps(r['messages']) for r in requests)
    print('Tutor tool calls through display: direct 1, explicit reference 2. Both invoke the independent examiner.')
    if with_topics:
     migrated=[block for request in requests for message in request['messages'] for block in (message['content'] if isinstance(message['content'],list) else []) if block.get('type')=='tool_result' and '"changed":true' in str(block) and '"status":"active"' in str(block)]
     assert migrated, 'The existing native reminder must be updated in place'
    assert sum('这是宿主发起的正式判题' in json.dumps(request['messages'],ensure_ascii=False) for request in requests)==(3 if with_decision else 4)
    if with_decision:
     calls=[json.loads(line) for line in (base/'decision.jsonl').read_text().splitlines()]
     assert [call['question'] for call in calls]==questions[:2] and '30 元' in calls[0]['key']
     assert all(sorted(call['checks'])==['card_complete','explained_rule','novel','verdict'] for call in calls)
    print('Browser [request → card, submit → feedback] ms (scripted local providers):',latencies,'mock Decision:',with_decision)
    assert not errors, errors
    print('Pinned DSH Web tutoring flow passed: real outline lock, model/diagnosis tools, inline target save, one confident mistake and 3 correct browser answers with independent grading evidence, SQLite evidence/mastery/FSRS scheduling and due review; synthetic local model, no live-model quality claim')
    browser.close()
  except Exception:
   print('HOST LOG', re.sub(r'\?token=[^\s]+','', (base/'host.log').read_text()))
   if (base/'requests.jsonl').exists():
    for line in (base/'requests.jsonl').read_text().splitlines()[-3:]:
     for m in json.loads(line)['messages'][-5:]:
      for b in m['content'] if isinstance(m['content'],list) else []:
       if b.get('is_error') or b.get('name')=='verification_record': print(str(b)[:340])
   raise
  finally:
   for process in [server,mock]:
    if process:
     process.terminate()
     try: process.wait(timeout=10)
     except subprocess.TimeoutExpired: process.kill(); process.wait()

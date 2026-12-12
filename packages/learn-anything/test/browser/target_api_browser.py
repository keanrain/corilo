"""Actual pinned DSH Web authentication and notes API; synthetic sessions, no model calls."""
import json, os, pathlib, re, shutil, socket, sqlite3, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright, expect
ROOT = pathlib.Path(__file__).resolve().parents[2]
candidates = [ROOT/'node_modules/@deepseek-ai/dsh/lib/bin.js', ROOT.parents[1]/'plugins/notes/node_modules/@deepseek-ai/dsh/lib/bin.js']
for cache in [pathlib.Path(os.environ.get('npm_config_cache', pathlib.Path.home()/'.npm'))]:
    candidates.extend(cache.glob('_npx/*/node_modules/@deepseek-ai/dsh/lib/bin.js'))
DSH = os.environ.get('LEARN_ANYTHING_DSH') or next((str(path) for path in candidates if path.is_file()), None)
assert DSH, 'Set LEARN_ANYTHING_DSH to the installed pinned DSH lib/bin.js'
pinned=json.loads((ROOT/'package.json').read_text())['engines']['dsh']
installed=json.loads((pathlib.Path(DSH).resolve().parents[1]/'package.json').read_text())['version']
assert installed==pinned, f'Expected pinned DSH {pinned}, got {installed}; set LEARN_ANYTHING_DSH'
for backend in ['legacy', 'sqlite']:
    with tempfile.TemporaryDirectory(prefix='tutor-native-api-') as temp:
        base = pathlib.Path(temp)
        kpdir = base / 'workspace' / '.learn' / 'kp'
        kpdir.mkdir(parents=True)
        kp = {'id':'demo','title':'Demo','kind':'knowledge','phase':'build','mastery':'none','models':[{'id':'map','type':'discriminative','concept':'A','phase':'build','mastery':'none','targetMap':{'statement':None,'examples':[]}}]}
        course={'goal':'Demo goal','status':'planning','chapters':[{'id':'chapter-1','title':'Demo chapter','kpIds':['demo']}],'resources':[]}
        def read_document(key):
            if backend == 'legacy': return json.loads((kpdir.parent/(key+'.json')).read_text())
            connection=sqlite3.connect((kpdir.parent/'learner.sqlite').as_uri()+'?mode=ro',uri=True)
            try: return json.loads(connection.execute('SELECT payload FROM documents WHERE key=?',(key,)).fetchone()[0])
            finally: connection.close()
        if backend == 'legacy':
            (kpdir/'demo.json').write_text(json.dumps(kp))
            (kpdir.parent/'course.json').write_text(json.dumps(course))
        else:
            # Initialize through the public storage boundary so the selected
            # database and its durable identity marker are published together.
            script='import * as store from '+json.dumps((ROOT/'src/host/store.js').as_uri())+'; import {readFileSync} from "node:fs"; const cwd=process.argv[1], data=JSON.parse(readFileSync(0,"utf8")); await store.withWorkspaceWrite(cwd,async()=>{await store.writeJson(store.paths(cwd).course,data.course); await store.writeJson(store.paths(cwd).kp("demo"),data.kp);});'
            result=subprocess.run(['node','--input-type=module','-e',script,str(kpdir.parent.parent)],input=json.dumps({'course':course,'kp':kp}),text=True,capture_output=True)
            assert result.returncode==0,result.stderr

        observer = base/'observer.mjs'
        observer.write_text("export const inject=['sessions']; export function apply(ctx){ for(const [id, agentPreset, origin] of [['tutor','learn-tutor'],['examiner','learn-examiner'],['child','learn-tutor','subagent']]) ctx.sessions.create(id,{meta:{cwd:" + json.dumps(str(base/'workspace')) + ",agentPreset,...(origin?{origin}:{})}}); }")
        patch = base/'patch.json'
        patch.write_text(json.dumps([{'insert':[{'id':'tutor-ui','name':str(ROOT/'src/host/ui.js')},{'id':'fixture','name':str(observer)}]}]))
        with (base/'host.log').open('w') as log:
            clean_env = {k: v for k, v in os.environ.items() if k not in ('GEMINI_API_KEY', 'LEARN_DECISION_API_KEY')}
            server = subprocess.Popen(['node',DSH,'web','--patch',str(patch),'--no-open','--port','0'],cwd=base,stdout=log,stderr=log,env=dict(clean_env,DSH_HOME=str(base/'harness'),DSH_AGENTS_HOME=str(base/'agents'),XDG_CONFIG_HOME=str(base/'config'),XDG_DATA_HOME=str(base/'data'),XDG_CACHE_HOME=str(base/'cache'),LEARN_ANYTHING_HOME=str(base/'global-learn')))
            try:
                url = None
                for _ in range(400):
                    found = re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)',(base/'host.log').read_text())
                    if found: url=found[1]; break
                    assert server.poll() is None, (base/'host.log').read_text()
                    time.sleep(.1)
                assert url, 'Native host did not become ready'
                origin=url.split('/?')[0]
                with sync_playwright() as p:
                    browser=p.chromium.launch(headless=True,executable_path=shutil.which('chromium') or None)
                    context=browser.new_context()
                    endpoint=origin+'/api/learn-anything/target/'
                    assert context.request.post(endpoint+'read',data={'sessionId':'tutor','kpId':'demo'}).status == 401
                    assert context.request.post(endpoint+'export',data={'sessionId':'tutor','kpId':'demo'}).status == 401
                    assert context.request.post(origin+'/api/learn-anything/settings/read',data={'sessionId':'tutor'}).status == 401
                    lab=origin+'/api/learn-anything/sql-lab/run'
                    query={'sessionId':'tutor','sql':'SELECT COUNT(*) FROM orders'}
                    assert context.request.post(lab,data=query).status==401
                    page=context.new_page(); page.goto(url)
                    page.wait_for_timeout(600)
                    for denied in ('child','examiner'):
                        assert context.request.post(lab,data={**query,'sessionId':denied}).status==403
                    assert context.request.post(lab,data=query,headers={'origin':'https://example.invalid'}).status==403
                    assert context.request.post(lab,data={**query,'sql':'SELECT * FROM orders'}).status==400
                    assert context.request.post(lab,data={**query,'sql':'X'*5000}).status==413
                    value=context.request.post(lab,data=query).json()['value']
                    assert not value['passed'] and value['example']['actual']==3 and value['example']['expected']==2
                    def api(action,args):
                        return context.request.post(endpoint+action,headers={'content-type':'application/json'},data=args)
                    current=api('read',{'sessionId':'tutor','kpId':'demo'})
                    assert current.status==200, (current.status,current.text())
                    current=current.json()['value']
                    args={'sessionId':'tutor','kpId':'demo','expected':current['revision'],'models':[{'id':'map','statement':'我的原话：满足 X 就是 Y。','annotation':'native API note','examples':[{'input':'X','output':'Y'}]}]}
                    saved=api('save',args)
                    assert saved.status==200, saved.text()
                    assert read_document('kp/demo')['models'][0]['targetMap']['annotation']=='native API note'
                    assert api('save',args).status==409
                    assert api('read',{'sessionId':'examiner','kpId':'demo'}).status==403
                    assert api('save',{**args,'sessionId':'child'}).status==403
                    hostile=context.request.post(endpoint+'read',headers={'content-type':'application/json','origin':'https://example.invalid'},data={'sessionId':'tutor','kpId':'demo'})
                    assert hostile.status==403, hostile.status
                    outline=origin+'/api/learn-anything/outline/'
                    def route(action, args):
                        return context.request.post(outline+action,headers={'content-type':'application/json'},data=args)
                    current=route('read',{'sessionId':'tutor'}).json()['value']
                    chapters=current['view']['chapters']
                    chapters[0]['kps'][0]['title']='Edited through native API'
                    locked=route('save',{'sessionId':'tutor','expected':current['revision'],'chapters':chapters,'status':'active'})
                    assert locked.status==200, locked.text()
                    assert read_document('course')['status']=='active'
                    assert read_document('kp/demo')['title']=='Edited through native API'
                    assert route('save',{'sessionId':'examiner'}).status==403
                    exported = api('export', {'sessionId': 'tutor', 'kpId': 'demo'})
                    assert exported.status == 200, exported.text()
                    export_val = exported.json()['value']
                    assert '# Edited through native API' in export_val['markdown']
                    assert '我的原话：满足 X 就是 Y。' in export_val['markdown']
                    assert api('export', {'sessionId': 'examiner', 'kpId': 'demo'}).status == 403
                    checked = api('check', {'sessionId': 'tutor', 'kpId': 'demo', 'modelId': 'map', 'statement': '只要满足条件 X 就属于 A，否则不算。'})
                    assert checked.status == 200, checked.text()
                    check_val = checked.json()['value']
                    assert check_val['mode'] == 'heuristic' and len(check_val['checks']) == 4, check_val
                    assert api('check', {'sessionId': 'examiner', 'kpId': 'demo', 'modelId': 'map', 'statement': 'x'}).status == 403
                    settings_url = origin + '/api/learn-anything/settings/'
                    def settings_api(action, args, headers=None):
                        return context.request.post(settings_url + action, headers={'content-type': 'application/json', **(headers or {})}, data=args)
                    prefs_res = settings_api('read', {'sessionId': 'tutor'})
                    assert prefs_res.status == 200, prefs_res.text()
                    prefs_val = prefs_res.json()['value']
                    assert prefs_val['preferences']['ui']['compactQuiz'] is False
                    assert prefs_val['decisionStatus']['serviceAvailable'] is False
                    saved_prefs = settings_api('save', {'sessionId': 'tutor', 'preferences': {'ui': {'compactQuiz': True}, 'decision': {'enabled': False, 'threshold': 0.9}}})
                    assert saved_prefs.status == 200, saved_prefs.text()
                    saved_val = saved_prefs.json()['value']
                    assert saved_val['preferences']['ui']['compactQuiz'] is True
                    assert saved_val['preferences']['decision']['threshold'] == 0.9
                    prefs_file = base / 'workspace' / '.learn' / 'preferences.json'
                    assert prefs_file.is_file()
                    prefs_disk = json.loads(prefs_file.read_text())
                    assert prefs_disk['ui']['compactQuiz'] is True and prefs_disk['decision']['threshold'] == 0.9
                    assert 'apiKey' not in json.dumps(prefs_disk)
                    reread_prefs = settings_api('read', {'sessionId': 'tutor'})
                    assert reread_prefs.status == 200
                    assert reread_prefs.json()['value']['preferences']['ui']['compactQuiz'] is True
                    assert reread_prefs.json()['value']['preferences']['decision']['threshold'] == 0.9
                    assert settings_api('save', {'sessionId': 'examiner', 'preferences': {'ui': {'compactQuiz': False}}}).status == 403
                    assert settings_api('read', {'sessionId': 'tutor'}, {'origin': 'https://example.invalid'}).status == 403
                    page.reload()
                    intro=page.get_by_role('button',name=re.compile(r'^(Continue|继续)$'))
                    close=page.get_by_role('button',name=re.compile(r'^(Close|关闭)$'))
                    # DSH onboarding can arrive after the sidebar has mounted.
                    page.add_locator_handler(intro, lambda: intro.click())
                    page.add_locator_handler(close, lambda: close.click())
                    # per-conversation override can be reset; the global scope needs no session
                    reset = settings_api('reset', {'sessionId': 'tutor'})
                    assert reset.status == 200 and reset.json()['value']['override'] is False, reset.text()
                    assert not prefs_file.exists()
                    assert settings_api('reset', {'sessionId': 'examiner'}).status == 403
                    assert settings_api('global/read', {}, {'origin': 'https://example.invalid'}).status == 403
                    assert context.request.post(settings_url + 'global/read', data={}).status == 200
                    page.get_by_role('button',name='Learn Agent',exact=True).click()
                    assert page.locator('.la-settings-page select').count() == 0
                    compact=page.locator('.la-settings').get_by_role('checkbox').last
                    expect(compact).not_to_be_checked()
                    compact.check()
                    page.get_by_role('button',name=re.compile(r'^(保存设置|Save settings)$')).click()
                    expect(page.locator('.la-settings [role=status]')).to_be_visible()
                    assert settings_api('global/read', {}).json()['value']['preferences']['ui']['compactQuiz'] is True
                    assert settings_api('read', {'sessionId':'tutor'}).json()['value']['preferences']['ui']['compactQuiz'] is True
                    global_file = base / 'global-learn' / 'preferences.json'
                    assert global_file.is_file() and json.loads(global_file.read_text())['ui']['compactQuiz'] is True
                    # no API key UI or route: credentials belong to the DSH shared service
                    assert page.locator('.la-settings input[type=password]').count() == 0
                    expect(page.locator('.la-settings-key')).to_be_visible()
                    expect(page.locator('.la-settings-adv')).to_have_count(0)
                    expect(page.locator('.la-settings').get_by_role('button',name=re.compile(r'^(测试连接|Test connection)$'))).to_have_count(0)
                    assert settings_api('global/read', {}).json()['value']['decisionStatus'].keys() == {'serviceAvailable', 'active'}
                    browser.close()
                print(backend+' pinned DSH Web API passed: unauthenticated 401, host-auth target read/save/check/export, outline lock, and settings read/save persistence, stale409, examiner/child403, hostile Origin403; no model calls')
            finally:
                server.terminate()
                try: server.wait(timeout=10)
                except subprocess.TimeoutExpired: server.kill(); server.wait()

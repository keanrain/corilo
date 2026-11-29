import json, os, pathlib, re, shutil, subprocess, tempfile, time
from playwright.sync_api import sync_playwright, expect
ROOT=pathlib.Path(__file__).resolve().parents[1]
def wait(check, timeout=15):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        value=check()
        if value:return value
        active_page=globals().get('page')
        if active_page:active_page.wait_for_timeout(50)
        else:time.sleep(.05)
    raise AssertionError('condition timeout')
with tempfile.TemporaryDirectory(prefix='corilo-review-') as temp:
    base=pathlib.Path(temp); notes=base/'notes';notes.mkdir()
    (base/'history').mkdir(); (base/'history/keep').write_bytes(b'legacy data unchanged')
    (notes/'same.md').write_text('target same text')
    config=base/'overlay.json'
    config.write_text(json.dumps([{'insert':[
        {'id':'corilo-notes','name':str(ROOT/'index.mjs'),'config':{'root':str(notes),'interface':'classic','stateRoot':str(base/'history')}},
    ]},{'id':'workspace-controller','config':{'documentsDirectory':str(base/'workspace')}}]))
    logfile=base/'host.log'
    with logfile.open('w') as log:
        host=subprocess.Popen(['node',str(ROOT/'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',str(config),'--no-open','--port','0'],cwd=base,stdout=log,stderr=log,env=dict(os.environ,HOME=str(base/'home'),DSH_HOME=str(base/'runtime'),DSH_AGENTS_HOME=str(base/'agents'),XDG_CONFIG_HOME=str(base/'config')))
        try:
            def address():
                assert host.poll() is None
                match=re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)',logfile.read_text())
                return match[1] if match else None
            url=wait(address)
            with sync_playwright() as p:
                browser=p.chromium.launch(headless=True,executable_path=shutil.which('chromium') or None)
                context=browser.new_context(locale='zh-CN', viewport={'width':1400,'height':1000})
                context.add_init_script("window.notesDbOpens=0;const original=indexedDB.open.bind(indexedDB);indexedDB.open=(name,...args)=>{if(String(name).startsWith('corilo-notes')){window.notesDbOpens++;throw Error('No notes IndexedDB expected');}return original(name,...args);};")
                page=context.new_page()
                external=[];context.on('request',lambda r:external.append(r.url.split('?')[0]) if r.url.startswith('http') and not r.url.startswith(url.split('/?')[0]+'/') else None)
                errors=[]; page.on('pageerror',lambda e:errors.append(str(e)))
                page.goto(url)
                page.get_by_role('button',name=re.compile('^(Continue|继续)$')).click()
                page.get_by_role('button',name=re.compile('^(Close|关闭)$')).click()
                page.get_by_role('button',name='笔记',exact=True).click()
                # A leftover `interface: classic` boots and shows the Files.md workspace (the warning is unit-tested).
                iframe=page.locator('iframe');expect(iframe).to_be_visible()
                frame=iframe.content_frame
                expect(frame.locator('#sidebar')).to_contain_text('same')
                assert page.get_by_role('region',name='Corilo 笔记').count()==0
                assert page.get_by_role('textbox',name='笔记正文').count()==0
                origin=url.split('/?')[0]
                # Endpoints that only served the removed classic page are gone; recovery/history ones never existed.
                for method in ['list','browse','search','read','create','save','rename','history','readRevision','restore','trash','listTrash','restoreTrash']:
                    response=context.request.post(origin+'/api/corilo-notes/'+method,data={})
                    assert response.status in [404,405], (method,response.status)
                assert context.request.post(origin+'/api/corilo-notes/identity',data={}).json()['value']['interface']=='filesmd'
                # Files that the page can never request are not served: a graceful 404.
                for name in ['welcome.js','offline.js','manifest.json','img/bot.gif']:
                    assert context.request.get(origin+'/api/corilo-notes/workspace/'+name).status==404, name
                assert page.evaluate('window.notesDbOpens')==0
                assert [x.name for x in (base/'history').iterdir()]==['keep']
                assert (base/'history/keep').read_bytes()==b'legacy data unchanged'
                assert (notes/'same.md').read_text()=='target same text'
                assert errors==[],errors
                assert external==[],external
                print('Core notes Harness passed: classic config falls back to Files.md; legacy state untouched; classic-only endpoints and unused vendor files are gone.')
                browser.close()
        finally:
            host.terminate();host.wait(timeout=20)

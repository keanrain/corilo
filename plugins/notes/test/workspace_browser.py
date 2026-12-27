"""Actual published Harness + pinned Files.md; synthetic disk data, zero models."""
import os,json,pathlib,tempfile,subprocess,re,time,shutil,base64
from playwright.sync_api import sync_playwright,expect
ROOT=pathlib.Path(__file__).resolve().parents[1]
def run():
 with tempfile.TemporaryDirectory(prefix='corilo-workspace-browser-') as temp:
  base=pathlib.Path(temp);notes=base/'notes';notes.mkdir()
  (notes/'Cafe\u0301.md').write_text('保留原始文件名')
  (notes/'Hello.md').write_text('原始正文\n- [ ] 阅读')
  (notes/'Later.md').write_text('- [ ] 准备晚饭\n- [x] 买菜\n')
  image=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
  (notes/'media').mkdir()
  (notes/'media'/'small.png').write_bytes(image)
  capture=(notes/'Chat.md')
  capture.write_bytes('保留旧收集内容\r\n'.encode('utf-8'))
  overlay=base/'overlay.json';overlay.write_text(json.dumps([{'insert':[{'id':'corilo-notes','name':str(ROOT/'index.mjs'),'config':{'root':str(notes)}}]},{'id':'workspace-controller','config':{'documentsDirectory':str(base/'agent-workspace')}}]))
  with (base/'host.log').open('w') as log:
   host=subprocess.Popen(['node',str(ROOT/'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--patch',str(overlay),'--no-open','--port','0'],cwd=base,stdout=log,stderr=log,env=dict(os.environ,HOME=str(base/'home'),DSH_HOME=str(base/'harness'),DSH_AGENTS_HOME=str(base/'agents'),XDG_CONFIG_HOME=str(base/'config')))
   try:
    url=None
    for n in range(400):
     m=re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)',(base/'host.log').read_text())
     if m:url=m[1];break
     assert host.poll() is None,'Harness startup failed'
     time.sleep(.1)
    assert url,'Harness readiness timed out'
    origin=url.split('/?')[0]
    with sync_playwright() as p:
     browser=p.chromium.launch(headless=True,executable_path=shutil.which('chromium') or None)
     context=browser.new_context(locale='zh-CN', viewport={'width':1440,'height':1000});page=context.new_page();errors=[];external=[]
     page.on('pageerror',lambda e:errors.append(str(e)))
     context.on('request',lambda r:external.append(r.url.split('?')[0]) if r.url.startswith('http') and not r.url.startswith(origin+'/') else None)
     page.add_init_script("window.__coriloPending=0;new MutationObserver(r=>{for(const m of r)for(const n of m.addedNodes)if((n.nodeType===1&&(n.matches('.corilo-todos-pending,.corilo-notes-pending')||n.querySelector('.corilo-todos-pending,.corilo-notes-pending'))||/正在连接任务服务|正在打开笔记库/.test(n.textContent||'')))window.__coriloPending++;}).observe(document,{subtree:true,childList:true})")
     deferred=[]
     reads=[];media_requests=[]
     def observe_reads(request):
      if request.url.endswith('/workspace/fs') and request.post_data_json.get('method')=='read':
       reads.append(request.post_data_json['path'].lstrip('/'))
      if '/workspace/media?' in request.url:
       media_requests.append(request.url)
     page.on('request',observe_reads)
     workspace_fs='**/api/corilo-notes/workspace/fs'
     def hold_first_read(route):
      if not deferred:
       deferred.append(route)
      else:
       route.continue_()
     page.route(workspace_fs,hold_first_read)
     page.goto(url)
     page.get_by_role('button', name=re.compile('^(Continue|继续)$')).click()
     close_btn = page.get_by_role('button', name=re.compile('^(Close|关闭|Configure later|稍后配置)$'))
     try:
      close_btn.wait_for(state='visible', timeout=10000)
      close_btn.click()
     except Exception:
      pass
     page.get_by_role('button', name='笔记', exact=True).click()
     pending=page.get_by_text('正在打开笔记库…',exact=True)
     expect(pending).to_be_visible()
     deadline=time.monotonic()+15
     while not deferred and time.monotonic()<deadline:page.wait_for_timeout(50)
     assert deferred,'The iframe never requested the workspace files'
     iframe=page.locator('iframe[title="Corilo 笔记库"]')
     expect(iframe).to_be_hidden()
     deferred[0].continue_()
     page.unroute(workspace_fs,hold_first_read)
     expect(pending).to_be_hidden()
     expect(iframe).to_be_visible()
     frame=iframe.content_frame
     panel=page.get_by_role('region',name='笔记库面板',exact=True)
     for inset,width in [(0,1440),(37,1440),(37,1240),(0,1440)]:
      page.set_viewport_size({'width':width,'height':1000})
      panel.evaluate("(el,n)=>el.style.setProperty('--dsh-frame-top-clearance',n+'px')",inset)
      page.wait_for_function("""n=>{
       const p=document.querySelector('section[aria-label="笔记库面板"]').getBoundingClientRect()
       const frame=document.querySelector('iframe').getBoundingClientRect()
       return Math.abs(frame.top-p.top-n)<1 && Math.abs(frame.bottom-p.bottom)<1 && Math.abs(frame.left-p.left)<1
      }""",arg=inset,timeout=6000)
     panel.evaluate("el=>el.style.removeProperty('--dsh-frame-top-clearance')")
     expect(frame.locator('#content')).to_have_css('border-radius','0px')
     expect(frame.locator('body')).to_have_css('background-color','rgb(249, 250, 251)')
     expect(frame.locator('#content')).to_have_css('background-color','rgb(255, 255, 255)')
     page.emulate_media(color_scheme='dark')
     expect(frame.locator('body')).to_have_css('background-color','rgb(27, 27, 29)')
     expect(frame.locator('#content')).to_have_css('background-color','rgb(21, 21, 23)')
     # Explicit DSH preferences override the OS color scheme in the retained iframe.
     page.get_by_role('button',name='账号菜单',exact=True).click()
     page.get_by_role('menuitem',name='设置',exact=True).click()
     page.get_by_role('button',name='浅色',exact=True).click()
     expect(frame.locator('body')).to_have_css('background-color','rgb(249, 250, 251)')
     expect(frame.locator('#content')).to_have_css('background-color','rgb(255, 255, 255)')
     page.emulate_media(color_scheme='light')
     page.get_by_role('button',name='深色',exact=True).click()
     expect(frame.locator('body')).to_have_css('background-color','rgb(27, 27, 29)')
     expect(frame.locator('#content')).to_have_css('background-color','rgb(21, 21, 23)')
     page.get_by_role('button',name='跟随系统',exact=True).click()
     page.get_by_role('button',name='关闭',exact=True).last.click()
     expect(frame.locator('body')).to_have_css('background-color','rgb(249, 250, 251)')
     expect(frame.locator('#corilo-workspace-alert')).to_be_hidden()
     expect(frame.get_by_text('已保存到主机',exact=True)).to_have_count(0)
     actual=page.frames[-1]
     # Notes only: the workspace opens a note; no capture page, capture entry or Agent button.
     wait_open=time.monotonic()+15
     while not actual.evaluate("typeof editor.path==='string'") and time.monotonic()<wait_open:time.sleep(.1)
     assert actual.evaluate("!isChat&&editor.path.endsWith('.md')&&editor.path!==CHAT_PATH")
     assert reads==[actual.evaluate("editor.path.slice(1)")],reads
     assert not media_requests,media_requests
     page.remove_listener('request',observe_reads)
     assert capture.read_bytes()=='保留旧收集内容\r\n'.encode('utf-8')
     expect(frame.locator('#chat-container')).to_be_hidden()
     expect(frame.locator('#sidebar .sidebar-chat')).to_be_hidden()
     expect(frame.locator('#corilo-agent')).to_have_count(0)
     # Vendor images are served byte for byte, so the browser can decode them.
     assert actual.evaluate("async()=>(await createImageBitmap(await (await fetch('img/icon.png')).blob())).width")==512
     def wait(check,timeout=15):
      deadline=time.monotonic()+timeout
      while time.monotonic()<deadline:
       if check():return
       page.wait_for_timeout(50)
      raise AssertionError('Workspace evidence timed out')
     async_api={'content-type':'application/json'}
     identity=context.request.post(origin+'/api/corilo-notes/identity',headers=async_api,data={}).json()['value']
     assert identity['interface']=='filesmd'
     headers={'content-type':'application/json','x-corilo-workspace-id':identity['workspaceId']}
     def api(method,**args):
      result=context.request.post(origin+'/api/corilo-notes/workspace/fs',headers=headers,data={'method':method,**args}).json()
      assert result['ok'],result
      return result['value']
     assert context.request.get(origin+'/api/corilo-notes/workspace/index.html').status==200
     assert api('read',path='Hello.md')['etag']
     assert not context.request.post(origin+'/api/corilo-notes/workspace/fs',headers=async_api,data={'method':'list','path':''}).json()['ok']
     assert not context.request.post(origin+'/api/corilo-notes/workspace/fs',headers=headers,data={'method':'read','path':'../secret.md'}).json()['ok']
     # All native entry points remain present, with no second model settings UI.
     for selector in ['#new-file','#new-folder','#open-folder-btn','#random-file','#tree']:
      expect(frame.locator(selector)).to_be_visible()
     # Test the real CodeMirror theme in both modes without persisting a
     # temporary heading into the user's note (the save loop is paused).
     actual.evaluate("""()=>{clearInterval(window.saver);window.originalDoc=editor.getValue();
       editor.setValue('# One\\n## Two\\n### Three\\n- [ ] Todo\\n- [x] Done\\nEnd');editor.focus()}""")
     for mode in ['dark','light']:
      page.emulate_media(color_scheme=mode)
      for active in (5,3,4):
       actual.evaluate('n=>editor.setCursor(n,0)',active)
       for level,size in enumerate(['24px','19px','16px'],1):
        title=frame.locator(f'#editor-container .CodeMirror-code .cm-header-{level}:not(.cm-formatting)').first
        expect(title).to_have_css('font-size',size)
        assert 'BlinkMacSystemFont' in title.evaluate('el=>getComputedStyle(el).fontFamily')
       boxes=frame.locator('#editor-container .CodeMirror-code span.cm-formatting-task')
       expect(boxes).to_have_count(2)
       for i in range(2):
        expect(boxes.nth(i)).to_have_css('background-image','none')
        expect(boxes.nth(i)).to_have_css('width','16px')
        expect(boxes.nth(i)).to_have_css('color','rgba(0, 0, 0, 0)')
        assert boxes.nth(i).evaluate("el=>getComputedStyle(el,'::after').content") == ('""' if i else 'none')
      frame.locator('#close-sidebar').hover()
      expect(frame.locator('#close-sidebar')).to_have_css('color','rgb(249, 250, 251)' if mode=='dark' else 'rgb(15, 17, 21)')
     actual.evaluate("""()=>{editor.setValue(window.originalDoc); editor.markClean();editor.clearHistory();
       window.saver=setInterval(()=>{if(!coriloBlocked.size)syncCurrentFile().catch(coriloError);},1000)}""")
     # The icon-only toolbar and single-pane reading layout match Notes 0.15.0.
     expect(frame.locator('#new-file')).to_have_text('')
     expect(frame.locator('#new-file')).to_have_css('width','32px')
     expect(frame.locator('#new-file svg')).to_have_css('width','16px')
     expect(frame.locator('#editor-container pre.CodeMirror-line:not(.HyperMD-header)').first).to_have_css('font-size','14px')
     measure=frame.locator('#editor-container .CodeMirror').evaluate('''cm=>{
      const style=getComputedStyle(cm.querySelector('.CodeMirror-scroll'));
      return cm.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
     }''')
     assert abs(measure-800)<1, measure
     expect(frame.locator('.tree-item.selected').first).to_have_css('background-color','rgb(235, 238, 242)')
     assert actual.evaluate("getComputedStyle(document.body, '::before').content === 'none'")
     assert frame.locator('#corilo-input, #corilo-model, #corilo-send').count()==0
     page.once('dialog',lambda dialog:dialog.accept('原生目录'))
     frame.locator('#new-folder').click();wait(lambda:(notes/'原生目录').is_dir())
     actual.evaluate("async()=>{await newFile('/原生目录');await syncCurrentFile()}")
     assert (notes/'原生目录/未命名.md').is_file()
     # Real native new-file control and editing surface.
     frame.locator('#new-file').click()
     # The placeholder title is selected, so typing names the note at once.
     wait(lambda:actual.evaluate("editor.getSelection()==='未命名'"))
     wait(lambda:actual.evaluate("()=>editor.path==='/inbox/未命名.md'"))
     frame.locator('.CodeMirror').first.click();page.keyboard.press('Control+End');page.keyboard.insert_text('直接写作，保存为普通 Markdown')
     wait(lambda:(notes/'inbox/未命名.md').read_text()=='直接写作，保存为普通 Markdown')
     # The first write can reach disk before the editor receives its acknowledgement.
     # Finish that save before intercepting the next one.
     wait(lambda:actual.evaluate('!coriloSaving && editor.isClean()'))
     # A navigation must not discard text typed while its save acknowledgement is pending.
     actual.evaluate("""()=>{
      clearInterval(window.saver);
      const originalFetch=window.fetch;
      window.fetch=async(...args)=>{
       const request=args[1]?.body&&JSON.parse(args[1].body);
       if(request?.method==='write'){
        window.fetch=originalFetch;
        const response=await originalFetch(...args);
        await new Promise(resolve=>{window.releaseSave=resolve;});
        return response;
       }
       return originalFetch(...args);
      };
      editor.replaceRange('，第一段',{line:editor.lastLine(),ch:editor.getLine(editor.lastLine()).length});
      window.navigationResult=null;
      openFile('/Hello.md').then(()=>window.navigationResult='opened',error=>window.navigationResult=error.message);
     }""")
     wait(lambda:actual.evaluate('Boolean(window.releaseSave)'))
     actual.evaluate("()=>{window.chatResult=null;openChat().then(()=>window.chatResult='opened',error=>window.chatResult=error.message);editor.replaceRange('，等待时的新输入',{line:editor.lastLine(),ch:editor.getLine(editor.lastLine()).length});window.releaseSave();}")
     wait(lambda:actual.evaluate('window.navigationResult!==null&&window.chatResult!==null'))
     assert actual.evaluate("!isChat"), 'A capture-page request must keep the open note'
     assert actual.evaluate("editor.path==='/inbox/未命名.md'&&!editor.isClean()&&editor.getValue().includes('等待时的新输入')"), 'Navigation discarded input typed during save'
     assert '等待时的新输入' not in (notes/'inbox/未命名.md').read_text()
     actual.evaluate('async()=>{await syncCurrentFile();}')
     assert '等待时的新输入' in (notes/'inbox/未命名.md').read_text()
     actual.evaluate("()=>{window.saver=setInterval(()=>{if(!coriloBlocked.size)syncCurrentFile().catch(coriloError);},1000);}")
     # The filename is the editable first heading, with native rename semantics.
     actual.evaluate("()=>editor.replaceRange('# 新名字',{line:0,ch:0},{line:0,ch:editor.getLine(0).length})")
     wait(lambda:(notes/'inbox/新名字.md').exists() and not (notes/'inbox/未命名.md').exists())
     assert (notes/'inbox/新名字.md').read_text()=='直接写作，保存为普通 Markdown，第一段，等待时的新输入'
     # Split-pane version ownership and unchanged underlying Markdown checklists.
     actual.evaluate("async()=>{await openFile('/Later.md',true,'editor2-textarea');}")
     expect(frame.locator('#editor2-container')).to_be_visible()
     # Measure the rendered checked item, including opacity and the actual pane background.
     done=frame.locator('#editor2-container .cm-formatting-task.cm-property ~ .cm-list-1').filter(has_text='买菜')
     def luminance(rgb):
      channels=[v/255 for v in rgb]
      r,g,b=[v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4 for v in channels]
      return .2126*r+.7152*g+.0722*b
     # CodeMirror can replace spans on theme changes. Let Playwright resolve the
     # current item for each check, then measure contrast for the verified pair.
     for theme,ink,paper in [('dark',(192,197,206),(21,21,23)),('light',(81,89,102),(255,255,255))]:
      page.emulate_media(color_scheme=theme)
      expect(frame.locator('#editor2-container')).to_have_css('background-color',f'rgb{paper}')
      expect(done).to_have_css('color',f'rgb{ink}')
      expect(done).to_have_css('opacity','1')
      expect(done).to_have_css('text-decoration-line','line-through')
      a,b=luminance(ink),luminance(paper)
      contrast=(max(a,b)+.05)/(min(a,b)+.05)
      assert contrast>=4.5,(theme,contrast)
     # A wrapped cursor must remain visible and clickable after each layout change.
     for width in [1250,390,1440]:
      page.set_viewport_size({'width':width,'height':1000})
      wait(lambda:actual.evaluate("""()=>{
       const [a,b]=[editor,editor2].map(cm=>cm.getWrapperElement().getBoundingClientRect());
       if (innerWidth<600 ? a.bottom>b.top : a.right>b.left) return false;
       const pos={line:1,ch:editor.getLine(1).length-1},box=editor.charCoords(pos,'window');
       const hit=editor.coordsChar({left:box.left+.5,top:(box.top+box.bottom)/2},'window');
       return box.left>=a.left&&box.right<=a.right&&box.bottom<=a.bottom&&hit.line===pos.line&&hit.ch===pos.ch;
      }"""))
     frame.locator('#editor2-container .cm-formatting-task').first.click()
     wait(lambda:(notes/'Later.md').read_text().startswith('- [x] 准备晚饭'))
     # File navigation replaces the editor instance. Its IME and conflict guards still apply.
     wait(lambda:actual.evaluate('!coriloSaving && editor2.isClean()'))
     assert actual.evaluate("""async()=>{
      clearInterval(window.saver);
      const input=editor2.getInputField();
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      try {await syncCurrentFile();return false;}
      catch (error){return error.message.includes('组字');}
      finally {input.dispatchEvent(new CompositionEvent('compositionend'));}
     }""")
     (notes/'Later.md').write_text('外部变更')
     actual.evaluate("""()=>{
      editor2.replaceRange('未保存的文字',{line:1,ch:Infinity});
      editor.focus();
      hideEditor2();
     }""")
     frame.locator('#editor2-container #corilo-verify').click()
     expect(frame.locator('#corilo-latest textarea')).to_have_value('外部变更')
     assert actual.evaluate("editor2.getValue().includes('未保存的文字')&&!editor2.isClean()")
     page.once('dialog',lambda dialog:dialog.accept())
     frame.locator('#corilo-adopt').click()
     assert actual.evaluate("editor2.isClean()&&editor2.getValue().includes('外部变更')&&editor.getValue().includes('等待时的新输入')")
     actual.evaluate('hideEditor2()')
     # The main note owns the resume target after rename and split-pane navigation.
     actual.evaluate("async()=>{await syncCurrentFile()}")
     actual.evaluate(r"""async()=>{
       editor.replaceRange('\n' + '一段文字\n'.repeat(180), {line:editor.lastLine(),ch:Infinity});
       await syncCurrentFile();
       editor.setCursor(80,2);
       editor.scrollTo(null,1200);
     }""")
     wait(lambda:actual.evaluate("JSON.parse(localStorage.getItem(coriloPositionKey()))?.top===1200"))
     actual.goto(actual.url)
     wait(lambda:actual.evaluate("typeof editor!=='undefined' && editor?.path==='/inbox/新名字.md' && editor.getCursor().line===80"))
     assert actual.evaluate("editor.getCursor().ch===2 && Math.abs(editor.getScrollInfo().top-1200)<3")
     # Native keyboard search is retained.
     frame.locator('body').press('Control+k')
     expect(frame.locator('#search')).to_be_visible()
     frame.locator('#search-input').fill('Hello')
     expect(frame.locator('#search-results')).to_contain_text('Hello')
     for key in ['Tab','Shift+Tab']:
      frame.locator('#search-input').press(key)
      expect(frame.locator('#search-input')).to_be_focused()
     frame.locator('#search-input').press('Escape')
     expect(frame.locator('#search')).to_be_hidden()
     # Upstream capture triggers (idle timer, shortcuts) keep the open note.
     assert actual.evaluate("async()=>{const before=editor.path;await openChat();return editor.path===before&&!isChat}")
     frame.locator('body').press('Control+Enter')
     assert actual.evaluate('!isChat')
     # The note requests media only when it displays an attachment.
     (notes/'Image.md').write_text('![Test image](media/small.png)\n\nSample text.')
     with page.expect_response(lambda response:'/workspace/media?' in response.url) as media:
      actual.evaluate("async()=>{await coriloReload();await openFile('/Image.md');editor.setCursor(3,0);}")
     assert media.value.status==200 and media.value.body()==image
     wait(lambda:actual.evaluate("document.querySelector('img.hmd-image')?.naturalWidth===1"))
     unauthorized=p.request.new_context()
     try:
      assert unauthorized.get(media.value.url).status==401
     finally:
      unauthorized.dispose()
     # Existing decomposed Unicode filenames address the original Linux file.
     actual.evaluate('(filename)=>openFile(filename)','/Cafe\u0301.md')
     actual.evaluate("()=>editor.replaceRange('，继续编辑',{line:editor.lastLine(),ch:editor.getLine(editor.lastLine()).length})")
     wait(lambda:(notes/'Cafe\u0301.md').read_text()=='保留原始文件名，继续编辑')
     assert not (notes/'Café.md').exists()
     # Navigating to another Harness panel preserves the iframe and its editor session.
     actual.evaluate("async()=>{await coriloReload();await openFile('/Hello.md');}")
     actual.evaluate("()=>{window.frameProof='retained';}")
     page.evaluate('window.__coriloPending=0')
     page.get_by_role('button',name='插件',exact=True).click();expect(iframe).not_to_be_visible()
     page.get_by_role('button',name='笔记',exact=True).click();expect(iframe).to_be_visible()
     # Returning to the panel reuses the remembered interface: no loading placeholder.
     assert page.evaluate('window.__coriloPending')==0
     assert actual.evaluate('window.frameProof')=='retained'
     # Stale writes preserve both editor text and external disk content.
     # Returning to the panel starts a read-only reload. Programmatic CodeMirror
     # edits bypass that lock, unlike user input; finish the reload before editing.
     actual.evaluate("async()=>{clearInterval(window.saver);await coriloReloading;await coriloNavigation;editor.replaceRange('待核对输入',{line:editor.lastLine(),ch:0});}")
     (notes/'Hello.md').write_text('外部新版本')
     actual.evaluate('async()=>{try{await syncCurrentFile()}catch(e){coriloError(e)}}')
     expect(frame.locator('#corilo-error')).to_contain_text('其他位置修改')
     alert=frame.locator('#corilo-workspace-alert')
     expect(alert).to_be_visible()
     assert actual.evaluate("""() => {
      const panel=document.querySelector('#corilo-workspace-alert');
      const bounds=panel.parentElement.getBoundingClientRect();
      return panel.getBoundingClientRect().top>bounds.top+bounds.height/2;
     }""")
     assert (notes/'Hello.md').read_text()=='外部新版本'
     assert '待核对输入' in actual.evaluate('editor.getValue()')
     frame.locator('#corilo-verify').click();expect(frame.get_by_role('textbox',name='文件最新内容')).to_have_value('外部新版本')
     page.once('dialog',lambda dialog:dialog.accept());frame.locator('#corilo-adopt').click()
     wait(lambda:actual.evaluate('editor.isClean()'))
     # A dropped successful reply never becomes an automatic write retry.
     mutations=[]
     page.on('request',lambda r:mutations.append(r.post_data_json) if r.url.endswith('/workspace/fs') and r.post_data_json.get('method')=='write' else None)
     def lose_reply(route):
      if route.request.post_data_json.get('method')=='write':
       assert route.fetch().json()['ok'];route.abort();page.unroute('**/workspace/fs',lose_reply)
      else:route.continue_()
     page.route('**/workspace/fs',lose_reply)
     actual.evaluate("async()=>{editor.replaceRange('响应丢失',{line:editor.lastLine(),ch:0});try{await syncCurrentFile()}catch(e){coriloError(e)}}")
     expect(frame.locator('#corilo-error')).to_contain_text('结果可能未知')
     count=len(mutations);page.wait_for_timeout(1200);assert len(mutations)==count
     frame.locator('#corilo-verify').click();wait(lambda:actual.evaluate('editor.isClean()'))
     assert len(mutations)==count
     # A lost rename reply is resolved against the new file, without retrying.
     def lose_rename(route):
      if route.request.post_data_json.get('method')=='rename':
       assert route.fetch().json()['ok'];route.abort();page.unroute('**/workspace/fs',lose_rename)
      else:route.continue_()
     page.route('**/workspace/fs',lose_rename)
     actual.evaluate("async()=>{editor.replaceRange('# 已核对的新文件名',{line:0,ch:0},{line:0,ch:editor.getLine(0).length});try{await syncCurrentFile()}catch(e){coriloError(e)}}")
     expect(frame.locator('#corilo-error')).to_contain_text('结果可能未知')
     assert (notes/'已核对的新文件名.md').exists() and not (notes/'Hello.md').exists()
     frame.locator('#corilo-verify').click();wait(lambda:actual.evaluate("editor.path==='/已核对的新文件名.md'&&editor.isClean()"))
     # Saving a conflict copy uses the same authenticated workspace boundary.
     (notes/'已核对的新文件名.md').write_text('原件的外部更新')
     actual.evaluate("async()=>{editor.replaceRange('保留在副本',{line:editor.lastLine(),ch:0});try{await syncCurrentFile()}catch(e){coriloError(e)}}")
     frame.locator('#corilo-copy').click()
     wait(lambda:(notes/'未命名.md').exists() and actual.evaluate("editor.path==='/未命名.md'&&editor.isClean()&&!coriloCopying&&!coriloReloading&&!coriloNavigating"))
     assert '保留在副本' in (notes/'未命名.md').read_text()
     assert (notes/'已核对的新文件名.md').read_text()=='原件的外部更新'
     # External media remain textual; the integration never fetches them.
     actual.evaluate("(text)=>editor.replaceRange(text,{line:editor.lastLine(),ch:editor.getLine(editor.lastLine()).length})", "\n![远程图片](https://example.invalid/private.png)")
     actual.evaluate('async()=>{await syncCurrentFile()}')
     page.wait_for_timeout(250)
     shots=pathlib.Path(os.environ.get('CORILO_BROWSER_ARTIFACT_DIR',str(base/'shots')));shots.mkdir(parents=True,exist_ok=True)
     page.screenshot(path=str(shots/'workspace-desktop.png'))
     page.set_viewport_size({'width':390,'height':844});page.wait_for_timeout(250)
     expect(frame.locator('#corilo-files')).to_have_count(0)
     assert actual.evaluate("document.querySelector('#content').getBoundingClientRect().top")<=8
     open_files=frame.get_by_role('button',name='打开文件列表',exact=True)
     open_files.click();expect(frame.locator('#sidebar')).to_be_visible()
     expect(frame.locator('#new-file')).to_be_focused()
     expect(frame.locator('#sidebar')).to_have_attribute('aria-modal','true')
     for key in ['Shift+Tab']*3 + ['Tab']*10:
      page.keyboard.press(key)
      assert actual.evaluate("document.querySelector('#sidebar').contains(document.activeElement)")
     for width,drawer_width in [(320,'272px'),(390,'320px')]:
      page.set_viewport_size({'width':width,'height':844})
      # The embedded document can resize a frame after the parent page.
      expect(frame.locator('#sidebar')).to_have_css('width',drawer_width)
      sidebar=frame.locator('#sidebar').bounding_box()
      edge=sidebar['x']
      for button in ['#new-file','#new-folder','#open-folder-btn','#random-file','#close-sidebar']:
       box=frame.locator(button).bounding_box()
       assert min(box['width'],box['height'])>=44,(button,box)
       assert box['x']>=edge,(width,button,box,edge)
       edge=box['x']+box['width']
      assert edge<=sidebar['x']+sidebar['width'],(width,edge,sidebar)
     page.keyboard.press('Escape')
     expect(frame.locator('#sidebar')).not_to_be_visible()
     expect(open_files).to_be_focused()
     open_files.press('Enter')
     # The file list overlays the note on phones; the note keeps its width.
     assert actual.evaluate("document.querySelector('#content').getBoundingClientRect().width")>=300, actual.evaluate("document.querySelector('#content').getBoundingClientRect().width")
     frame.locator('#corilo-scrim').click(position={'x':370,'y':400});expect(frame.locator('#sidebar')).not_to_be_visible()
     open_files.press('Enter');expect(frame.locator('#sidebar')).to_be_visible()
     leaf=frame.locator('#sidebar .tree-leaf:visible').first
     actual.evaluate("""()=>{clearInterval(window.saver);editor.replaceRange('保留编辑',{line:1,ch:0})}""")
     def fail_write(route):
      if route.request.post_data_json['method']=='write':
       route.fulfill(json={'ok':False,'error':{'status':400,'message':'测试写入失败'}})
      else: route.continue_()
     page.route(workspace_fs,fail_write)
     leaf.click()
     expect(frame.locator('#corilo-error')).to_contain_text('测试写入失败')
     expect(frame.locator('#sidebar')).to_be_visible()
     assert actual.evaluate("editor.getValue().includes('保留编辑') && !editor.isClean()")
     page.unroute(workspace_fs,fail_write)
     actual.evaluate("async()=>{await syncCurrentFile(true)}")
     leaf.click();expect(frame.locator('#sidebar')).not_to_be_visible()
     open_files.click();expect(frame.locator('#sidebar')).to_be_visible()
     frame.locator('#close-sidebar').click();expect(frame.locator('#sidebar')).not_to_be_visible()
     assert actual.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')
     page.screenshot(path=str(shots/'workspace-mobile.png'))
     assert not (notes/'archive/Log.txt').exists()
     assert capture.read_bytes()=='保留旧收集内容\r\n'.encode('utf-8')
     assert errors==[],errors
     assert external==[],external
     browser.close()
    print('Files.md in real Harness passed: native menus/new/edit/rename/split/task Markdown/media, notes-only (no capture page or Agent button), authenticated shared storage, retained panel navigation, stale/unknown saves, desktop/mobile; no model or external services.')
   finally:host.terminate();host.wait(timeout=20)
if __name__=='__main__':run()

"""Exercise SuperAgent in the same disposable DSH Web used by the integration suite."""
from pathlib import Path
import re
import sys

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'packages/learn-anything/test/browser'))
from tutor_host import check_contrast, sign_in, web_profile


def blocked_overview(route):
    # Render a blocked Worker and archived Main chat without starting a Worker or calling a model.
    response = route.fetch()
    payload = response.json()
    data = payload['value']
    data.update(paused=False, masterArchived=True)
    task = dict(data['tasks'][0], id='test-decision', status='waiting_human',
                workerSessionId='test-worker', title='确定调研方向',
                humanAction='优先调研哪条路线？', decisionOptions=['路线 A', '路线 B', 'Cancel task'])
    data['schedules'] = [dict(id=key, title='Schedule ' + key, active=True, kind='daily', time='09:00',
                              prompt='[Playbook:daily-briefing] superagent_list') for key in ('A', 'B')]
    data['inbox'] = [task]
    data['tasks'].insert(0, task)
    data['stats'].update(inbox=1, attention=1, total=2)
    route.fulfill(response=response, json=payload)


def check(page, url, base):
    sign_in(page, url)
    origin = url.split('/?')[0]
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    panel = page.locator('.corilo-sa')

    def button(name):
        return panel.get_by_role('button', name=name, exact=True)

    expect(panel.get_by_role('tab')).to_have_count(3)
    quick_input = panel.locator('.corilo-sa-quick-ask input')
    expect(quick_input).to_be_visible()
    check_open_failure(page, panel)

    # Add an ongoing goal with a progress note, plus a second goal to mark done
    quick_input.fill('preserve me')
    button('打开 SuperAgent 设置').click()
    settings = page.locator('.corilo-sa-native-settings')
    expect(settings).to_be_visible()
    page.keyboard.press('Escape')
    expect(settings).to_be_hidden()
    expect(quick_input).to_have_value('preserve me')
    panel.locator('.corilo-sa-quick-chip').first.click()
    expect(quick_input).to_have_value(re.compile('^preserve me .+'))
    expect(panel.locator('.corilo-sa-quick-hint')).to_contain_text('只填入')
    button('添加关注').click()
    goal_form = panel.locator('.corilo-sa-goal-form')
    expect(goal_form).to_be_visible()
    expect(goal_form.get_by_role('textbox', name='目标名称')).to_be_focused()
    goal_form.get_by_role('textbox', name='目标名称').fill('精读《无穷的开始》')
    goal_form.get_by_role('textbox', name='进展或偏好备注').fill('读到第 3 章，每周五复盘')
    button('保存目标').click()
    goal_card = panel.locator('.corilo-sa-goal-card').filter(has_text='精读《无穷的开始》')
    expect(goal_card).to_contain_text('精读《无穷的开始》')
    expect(goal_card).to_contain_text('读到第 3 章，每周五复盘')

    button('添加关注').click()
    goal_form.get_by_role('textbox', name='目标名称').fill('整理年度书单')
    button('保存目标').click()
    temp_goal = panel.locator('.corilo-sa-goal-card').filter(has_text='整理年度书单')
    expect(temp_goal).to_be_visible()
    temp_goal.get_by_role('button', name='标记完成').click()
    confirmation = panel.get_by_role('alertdialog', name='标记完成')
    expect(confirmation.get_by_role('button', name='再想想')).to_be_focused()
    page.keyboard.press('Shift+Tab')
    expect(confirmation.get_by_role('button', name='标记完成')).to_be_focused()
    page.keyboard.press('Tab')
    expect(confirmation.get_by_role('button', name='再想想')).to_be_focused()
    page.keyboard.press('Escape')
    expect(temp_goal).to_be_visible()
    temp_goal.get_by_role('button', name='标记完成').click()
    confirmation.get_by_role('button', name='标记完成').click()
    expect(temp_goal).to_have_count(0)
    expect(goal_card).to_be_visible()

    # The host tears down the panel when navigating to a session.
    draft = quick_input.input_value()
    page.route('**/api/corilo-superagent/master/prompt',
               lambda r: r.fulfill(json={'ok': True, 'value': {'sessionId': 'bound-main'}}), times=1)
    goal_card.get_by_role('button', name='在主对话继续推进').click()
    expect(page.locator('.corilo-sa-chat-row').get_by_role('button', name='进入学习')).to_be_visible()
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    expect(quick_input).to_have_value(draft)

    # Pause before dispatch so the real task stays deterministically queued without starting a Worker.
    pause_res = page.request.post(
        origin + '/api/corilo-superagent/pause',
        headers={'content-type': 'application/json'},
        data={'paused': True},
    )
    assert pause_res.status == 200 and pause_res.json()['ok'], pause_res.text()

    task_title = '整合调研记录 ' + 'CoriloResearch' * 8
    dispatch_res = page.request.post(
        origin + '/api/corilo-superagent/tasks/dispatch',
        headers={'content-type': 'application/json'},
        data={'title': task_title, 'brief': '验证长标题可读且能够通过键盘打开详情。', 'role': 'researcher'},
    )
    assert dispatch_res.status == 200 and dispatch_res.json()['ok'], dispatch_res.text()

    page.reload()
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    panel = page.locator('.corilo-sa')
    expect(panel.locator('.corilo-sa-header')).to_contain_text('已暂停')
    expect(button('恢复调度')).to_be_visible()

    row = panel.locator('.corilo-sa-row-title').get_by_role('button', name=task_title)
    expect(row).to_be_visible()
    page.route('**/api/corilo-superagent/tasks/read', lambda route: route.fulfill(status=503), times=1)
    row.press('Enter')
    detail = panel.get_by_role('dialog')
    detail.get_by_role('button', name='重试').click()
    followup = detail.get_by_role('textbox')
    followup.fill('keep this draft')
    bounds = followup.bounding_box()
    page.mouse.move(bounds['x'] + 10, bounds['y'] + 10)
    page.mouse.down()
    page.mouse.move(2, 2, steps=8)
    page.mouse.up()
    expect(followup).to_have_value('keep this draft')
    cancel = detail.get_by_role('button', name='取消', exact=True)
    cancel.click()
    warning = panel.get_by_role('alertdialog')
    expect(warning).to_be_visible()
    for _ in range(5):
        page.keyboard.press('Tab')
        assert warning.evaluate('dialog => dialog.contains(document.activeElement)')
    page.keyboard.press('Escape')
    expect(cancel).to_be_focused()
    expect(followup).to_have_value('keep this draft')
    page.keyboard.press('Escape')
    expect(row).to_be_focused()
    for key in ('Enter', 'Space'):
        row.press(key)
        expect(page.get_by_role('dialog', name=task_title)).to_be_visible()
        page.keyboard.press('Escape')
        expect(row).to_be_focused()

    check_memory_navigation(page, panel, origin, base)
    page.route('**/api/corilo-superagent/overview', blocked_overview)
    page.reload()
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    panel = page.locator('.corilo-sa')
    expect(panel.locator('.corilo-sa-header')).to_contain_text('主对话已归档')
    expect(button('切换主对话')).to_be_visible()
    inbox = panel.locator('.corilo-sa-inbox')
    expect(inbox).to_contain_text('优先调研哪条路线？')
    expect(inbox.get_by_role('button', name='路线 A')).to_be_visible()
    expect(inbox.get_by_role('button', name='打开执行对话')).to_be_visible()
    expect(inbox.get_by_role('button', name='确定调研方向')).to_have_attribute('aria-haspopup', 'dialog')
    cancel_decision = inbox.get_by_role('button', name='取消任务', exact=True)
    expect(cancel_decision).to_have_class(re.compile('sa-danger'))
    cancel_decision.click()
    panel.get_by_role('alertdialog').get_by_role('button', name='再想想').click()
    expect(cancel_decision).to_be_focused()
    check_schedules(page, panel)
    active_group = panel.locator('.corilo-sa-group[data-state="active"]')
    assert inbox.bounding_box()['y'] < active_group.bounding_box()['y']
    check_layout(page, panel)
    check_action_card(page)

    # A failed read cannot turn a pre-existing memory file into an empty editor.
    memory = base / 'assistant' / 'memory.md'
    memory.write_text('Original memory', encoding='utf-8')
    read_url = '**/api/corilo-superagent/memory/read'
    page.route(read_url, lambda route: route.fulfill(status=503), times=1)
    tabs = panel.get_by_role('tab')
    tabs.first.press('End')
    expect(tabs.last).to_be_focused()
    expect(panel.locator('.corilo-sa-memory-card')).to_be_visible()
    expect(tabs.last).to_have_attribute('aria-selected', 'true')
    card = panel.locator('.corilo-sa-memory-card')
    editor = card.get_by_role('textbox')
    expect(card.get_by_role('alert')).to_contain_text('未能读取')
    expect(editor).to_have_count(0)
    expect(card.get_by_role('button')).to_have_count(1)
    card.get_by_role('button', name='重试').click()
    expect(editor).to_have_value('Original memory')
    editor.fill('Draft in progress')
    tabs.last.press('ArrowLeft')
    expect(tabs.nth(1)).to_be_focused()
    expect(panel.locator('.corilo-sa-playbooks')).to_be_visible()
    tabs.nth(1).press('Home')
    expect(tabs.first).to_be_focused()
    tabs.last.click()
    expect(editor).to_have_value('Draft in progress')
    expect(button('保存记忆')).to_be_enabled()

    # A concurrent change must survive even when a tab still has the old draft.
    memory.write_text('Updated elsewhere', encoding='utf-8')
    button('保存记忆').click()
    expect(card.get_by_role('alert')).to_contain_text('路径已更改')
    expect(button('保存记忆')).to_be_disabled()
    expect(editor).to_have_value('Draft in progress')
    assert memory.read_text(encoding='utf-8') == 'Updated elsewhere'
    page.route(read_url, lambda route: route.fulfill(status=503), times=1)
    button('加载最新记忆').click()
    button('放弃草稿并加载').click()
    expect(card.get_by_role('alert')).to_contain_text('未能读取')
    expect(editor).to_have_value('Draft in progress')
    button('加载最新记忆').click()
    button('放弃草稿并加载').click()
    expect(editor).to_have_value('Updated elsewhere')
    editor.fill('Merged memory')
    button('保存记忆').click()
    expect(card.get_by_text('未保存', exact=True)).to_have_count(0)
    assert memory.read_text(encoding='utf-8') == 'Merged memory'

    check_artifact(page, panel, base)
    check_touch(page, url)
    check_session_activity(page)


def check_memory_navigation(page, panel, origin, base):
    memory = base / 'assistant' / 'memory.md'
    other = base / 'assistant' / 'other.md'
    # Same bytes in different paths must never make an old draft writable.
    for file in (memory, other):
        file.write_text('Shared original', encoding='utf-8')

    tab = panel.get_by_role('tab').last
    card = panel.locator('.corilo-sa-memory-card')
    editor = card.get_by_role('textbox')
    save = card.get_by_role('button', name='保存记忆')
    alert = card.get_by_role('alert')

    def todos():
        page.get_by_role('button', name='待办', exact=True).click()
        expect(page.locator('.planner-quick-add input')).to_be_visible()

    def reopen():
        page.get_by_role('button', name='SuperAgent', exact=True).click()
        tab.click()

    def configure(path):
        result = page.request.post(origin + '/api/corilo-superagent/settings/update', data={'memoryPath': path})
        assert result.status == 200 and result.json()['ok']

    tab.click()
    expect(editor).to_have_value('Shared original')
    editor.fill('Draft for original')
    todos()
    assert page.evaluate("!window.dispatchEvent(new Event('beforeunload', {cancelable:true}))")
    reopen()
    expect(editor).to_have_value('Draft for original')
    expect(save).to_be_enabled()
    panel.get_by_role('button', name='打开主对话', exact=True).click()
    expect(page.locator('.corilo-sa-chat-row').filter(has_text='SQL lab')).to_be_visible()
    reopen()
    expect(editor).to_have_value('Draft for original')
    expect(save).to_be_enabled()

    todos()
    configure(str(other))
    reopen()
    expect(alert).to_contain_text(str(other))
    expect(editor).to_have_value('Draft for original')
    expect(save).to_be_disabled()
    card.get_by_role('button', name='保留草稿并打开新文件').click()
    expect(editor).to_have_value('Shared original')
    expect(card.get_by_role('button', name=re.compile('查看其他文件的未保存草稿'))).to_contain_text(str(memory))
    editor.fill('Draft for other')

    # Let DSH persist the new file but hold the acknowledgement until the
    # editor has been unmounted, mounted again and requested a fresh read.
    page.evaluate("""() => {
      const original = window.fetch;
      window.fetch = async (url, init) => {
        if (!String(url).endsWith('/memory/write')) return original(url, init);
        window.fetch = original;
        const response = await original(url, init);
        await new Promise(resolve => { window.releaseMemoryWrite = resolve; });
        return response;
      };
    }""")
    save.click()
    page.wait_for_function("typeof window.releaseMemoryWrite === 'function'")
    assert other.read_text(encoding='utf-8') == 'Draft for other'
    assert memory.read_text(encoding='utf-8') == 'Shared original'
    todos()
    reopen()
    expect(editor).to_be_disabled()
    expect(editor).to_have_value('Draft for other')
    other.write_text('Newer edit after save', encoding='utf-8')
    page.evaluate("window.releaseMemoryWrite()")
    expect(editor).to_have_value('Newer edit after save')
    expect(editor).to_be_enabled()
    expect(save).to_be_disabled()

    # The original draft still points at its old revision. A separate edit
    # must be detected on re-entry without requiring a speculative write.
    todos()
    configure('')
    memory.write_text('External edit', encoding='utf-8')
    reopen()
    expect(alert).to_contain_text('路径已更改')
    expect(editor).to_have_value('Draft for original')
    expect(save).to_be_disabled()
    card.get_by_role('button', name='加载最新记忆').click()
    card.get_by_role('button', name='放弃草稿并加载').click()
    expect(editor).to_have_value('External edit')
    assert page.evaluate("window.dispatchEvent(new Event('beforeunload', {cancelable:true}))")
    assert memory.read_text(encoding='utf-8') == 'External edit'
    assert other.read_text(encoding='utf-8') == 'Newer edit after save'


def check_open_failure(page, panel):
    page.evaluate("""() => {
        const original = window.fetch;
        window.masterCount = 0;
        window.fetch = (url, init) => {
            if (!String(url).endsWith('/master/ensure')) return original(url, init);
            window.masterCount++;
            return new Promise(resolve => {
                window.rejectOpen = () => {
                    window.fetch = original;
                    resolve(Response.json({ok:false, error:{code:'superagent/500', message:'无法打开主对话'}}));
                };
            });
        };
    }""")
    open_chat = panel.get_by_role('button', name='打开主对话', exact=True)
    open_chat.click()
    open_chat.evaluate('el => el.click()')
    expect(open_chat).to_be_disabled()
    assert page.evaluate('window.masterCount') == 1
    page.evaluate('window.rejectOpen()')
    expect(panel.get_by_role('alert')).to_contain_text('无法打开主对话')
    expect(open_chat).to_be_enabled()
    open_chat.click()
    expect(page.locator('.corilo-sa-chat-row').get_by_role('button', name='进入学习')).to_be_visible()
    page.get_by_role('button', name='SuperAgent', exact=True).click()


def check_artifact(page, panel, base):
    page.set_viewport_size({'width': 1250, 'height': 800})
    panel.get_by_role('tab').first.click()
    name = 'sample #1.md'
    (base / 'coordinator' / name).write_text('Main copy', encoding='utf-8')
    # Supply two completed-task locations to the panel. The DSH resource reader is real.
    for suffix in ('A', 'B'):
        folder = base / 'assistant' / 'tasks' / ('sa-' + suffix)
        folder.mkdir(parents=True)
        expected = 'Deliverable ' + suffix
        (folder / name).write_text(expected, encoding='utf-8')

        def with_artifact(route):
            response = route.fetch()
            payload = response.json()
            payload['value'].update(cwd=str(folder), artifacts=[dict(label='Sample', path=name)])
            route.fulfill(response=response, json=payload)

        page.route('**/api/corilo-superagent/tasks/read', with_artifact, times=1)
        panel.locator('.corilo-sa-row-title button').first.click()
        panel.get_by_role('button', name='打开文件').click()
        sidebar = page.locator('[data-sidebar-right-session="bound-main"][data-sidebar-right-open]')
        expect(sidebar).to_contain_text(expected, timeout=15000)
        if suffix == 'A':
            page.get_by_role('button', name='SuperAgent', exact=True).click()


def check_schedules(page, panel):
    # Ignore AbortSignal in this stub to exercise stale responses even after
    # the browser has already delivered the superseded request.
    page.evaluate("""() => {
      const original = window.fetch;
      window.restoreSuperagentFetch = () => { window.fetch = original; };
      window.release = {};
      window.fetch = async (url, init) => {
        if (typeof url !== 'string' || !url.includes('corilo-superagent/schedules/')) {
          return original(url, init);
        }
        const {id} = JSON.parse(init.body);
        const method = url.split('/').at(-1);
        await new Promise(resolve => { window.release[method + id] = resolve; });
        return Response.json({ok:true, value:{records:[{messageId:id, deliveredAt:
          id === 'A' ? '2001-01-01T12:00:00Z' : '2002-01-01T12:00:00Z'}]}});
      };
    }""")
    panel.get_by_role('tab').nth(1).click()
    rows = panel.locator('.corilo-sa-rows .corilo-sa-row')
    expect(rows).to_have_count(2)
    assert 'superagent_list' not in panel.inner_text()
    first, second = rows.nth(0), rows.nth(1)
    first.get_by_role('button', name='历史').click()
    second.get_by_role('button', name='历史').click()
    page.evaluate('window.release.historyB()')
    history = second.locator('.corilo-sa-schedule-history')
    expect(history).to_contain_text('2002')
    page.evaluate('window.release.historyA()')
    run_a = first.get_by_role('button', name='立即运行')
    run_b = second.get_by_role('button', name='立即运行')
    run_a.click()
    run_b.click()
    expect(run_a).to_be_disabled()
    expect(run_b).to_be_disabled()
    page.evaluate('window.release.runA()')
    expect(run_a).to_be_enabled()
    expect(run_b).to_be_disabled()
    page.evaluate('window.release.runB()')
    expect(run_b).to_be_enabled()
    expect(history).to_contain_text('2002')
    expect(history).not_to_contain_text('2001')
    page.evaluate('window.restoreSuperagentFetch()')
    panel.get_by_role('tab').first.click()


def check_session_activity(page):
    # Render a known mixture through the real session-panel plugin. A failed task
    # or a decision used to count toward the island in every conversation.
    def activities(route):
        response = route.fetch()
        payload = response.json()
        data = payload['value']
        template = data['tasks'][0]
        tasks = [dict(template, id=status, status=status, title='Worker ' + status,
                      workerSessionId='session-' + status, workerParentSessionId='bound-main')
                 for status in ('waiting_human', 'failed', 'running')]
        data.update(paused=False, tasks=tasks)
        if 'stats' in data:
            data['stats'].update(inbox=2, active=1, running=1, queued=0)
            data['inbox'] = tasks[:2]
        else:
            data.update(inbox=2, active=1, running=1, queued=0)
        route.fulfill(response=response, json=payload)

    page.route('**/api/corilo-superagent/overview', activities)
    page.route('**/api/corilo-superagent/status', activities)
    page.set_viewport_size({'width': 1250, 'height': 800})
    page.reload()
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    page.get_by_role('button', name='打开主对话', exact=True).click()
    toggle = page.locator('#dsh-session-panel-toggle-bound-main')
    expect(toggle).to_have_accessible_name(re.compile(r'SuperAgent 后台任务 1'))
    toggle.click()
    main = page.locator('#dsh-session-panel-bound-main')
    for status in ('running', 'waiting_human', 'failed'):
        expect(main).to_contain_text('Worker ' + status)
    toggle.click()
    page.locator('.corilo-sa-chat-row').get_by_role('button', name='进入学习', exact=True).click()
    tutor = page.locator('#dsh-session-panel-toggle-tutor-flow')
    expect(tutor).to_be_visible()
    expect(page.locator('[data-sidebar-right-session="tutor-flow"] .la-map')).to_be_visible()
    expect(tutor).not_to_have_accessible_name(re.compile('SuperAgent 后台任务'))
    page.locator('[data-sidebar-right-toggle]:visible').click()
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    page.get_by_role('button', name='打开主对话', exact=True).click()
    page.locator('.corilo-sa-chat-row').get_by_role('button', name='进入学习', exact=True).click()
    expect(tutor).to_be_visible()
    expect(page.locator('[data-sidebar-right-expand]:visible')).to_be_visible()


def unbound_overview(route):
    response = route.fetch()
    payload = response.json()
    payload['value'].update(paused=False, masterSessionId=None, masterLocation=None)
    route.fulfill(response=response, json=payload)


def check_touch(page, url):
    context = page.context.browser.new_context(
        locale='en-US', has_touch=True, color_scheme='dark', reduced_motion='reduce',
        viewport={'width': 1250, 'height': 800},
        storage_state={'cookies': page.context.cookies(), 'origins': []})
    try:
        touch = context.new_page()
        errors = []
        touch.on('pageerror', lambda error: errors.append(str(error)))
        touch.set_default_timeout(15000)
        touch.route('**/api/corilo-superagent/overview', unbound_overview)
        touch.goto(url.split('?')[0])
        entry = touch.get_by_role('button', name='SuperAgent', exact=True)
        entry.tap()
        panel = touch.locator('.corilo-sa')
        expect(panel.get_by_role('button', name='Create Main chat')).to_be_visible()
        expect(panel.get_by_role('button', name='Add Goal', exact=True)).to_be_visible()
        check_layout(touch, panel, touch=True)
        check_action_card(touch)
        quick_input = panel.locator('.corilo-sa-quick-ask input')
        expect(quick_input).to_be_visible()
        expect(quick_input).to_have_css('font-size', '16px')
        assert quick_input.evaluate('el => el.scrollWidth <= el.clientWidth')
        assert not errors, errors
    finally:
        context.close()


def check_action_card(page):
    # Exercise an isolated chat card against the real DSH theme and CSS.
    page.evaluate("""() => {
        const fixture = document.createElement('section');
        fixture.id = 'superagent-card-fixture';
        fixture.className = 'corilo-sa-action-card';
        fixture.style.cssText = 'position:fixed;inset:0 auto auto 0;width:calc(100% - 72px);z-index:1000;background:var(--ui-bg)';
        fixture.innerHTML = '<form class="corilo-sa-inline-reply"><input><button class="sa-sm sa-primary">Submit decision</button></form>' +
            '<button class="sa-sm sa-ghost">Open SuperAgent</button>';
        document.body.append(fixture);
    }""")
    card = page.locator('#superagent-card-fixture')
    ghost = card.locator('.sa-ghost')
    for width in (320, 360, 390):
        page.set_viewport_size({'width': width, 'height': 800})
        assert card.evaluate('el => el.scrollWidth <= el.clientWidth')
        assert card.locator('input').bounding_box()['width'] >= 155
        expect(card.locator('input')).to_have_css('font-size', '16px')
        expect(ghost).to_have_css('height', '44px')
    card.locator('input').press('Tab')
    page.keyboard.press('Tab')
    expect(ghost).to_be_focused()
    expect(ghost).to_have_css('outline-style', 'solid')
    before = ghost.bounding_box()
    ghost.hover()
    assert before == ghost.bounding_box()
    expect(ghost).to_have_css('border-top-color', 'rgba(0, 0, 0, 0)')
    card.evaluate('el => el.remove()')


def check_layout(page, panel, *, touch=False):
    ratio = check_contrast(page, '.corilo-sa :is(h1,.corilo-sa-subtitle,.corilo-sa-quick-hint,.corilo-sa-pill,'
                                 '.corilo-sa-tab-count,.corilo-sa-meta,.corilo-sa-row-summary,button:enabled)')
    icons = check_contrast(page, '.corilo-sa button:enabled svg', threshold=3)
    print(f'Contrast text={ratio:.2f}, icons={icons:.2f}, touch={touch}', flush=True)
    header = panel.locator('.corilo-sa-header')
    expect(header).to_have_css('padding-top', '0px')
    panel.evaluate("el => el.style.setProperty('--dsh-frame-top-clearance', '38px')")
    expect(header).to_have_css('padding-top', '38px')
    panel.evaluate("el => el.style.removeProperty('--dsh-frame-top-clearance')")
    for width, height in [(1250, 800), (768, 900), (390, 844), (360, 780), (320, 680)]:
        page.set_viewport_size({'width': width, 'height': height})
        overflow = panel.evaluate("""root => [root, ...root.querySelectorAll(
          '.corilo-sa-header,.corilo-sa-tabs,.corilo-sa-body,.corilo-sa-quick-ask,.corilo-sa-goal-card,.corilo-sa-row,.corilo-sa-inbox-card,.sa-task-link'
        )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)""")
        assert not overflow, (width, overflow)
        size = 44 if touch or width < 640 else 32
        too_small = panel.evaluate("""(root, size) => Array.from(
          root.querySelectorAll('button, summary, input')
        ).filter(el => el.offsetWidth && (el.offsetWidth < size || el.offsetHeight < size))
         .map(el => [el.className, el.offsetWidth, el.offsetHeight])""", size)
        assert not too_small, (width, too_small)


if __name__ == '__main__':
    with web_profile(all_plugins=True) as args:
        check(*args)
    print('SuperAgent overview passed in DSH Web')

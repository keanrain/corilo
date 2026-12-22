"""Exercise SuperAgent in the same disposable DSH Web used by the integration suite."""
from pathlib import Path
import re
import sys

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'packages/learn-anything/test/browser'))
from tutor_host import sign_in, web_profile


def blocked_overview(route):
    # Render a blocked Worker and archived Main Session without starting a Worker or calling a model.
    response = route.fetch()
    payload = response.json()
    data = payload['value']
    data.update(paused=False, masterArchived=True)
    task = dict(data['tasks'][0], id='test-decision', status='waiting_human',
                workerSessionId='test-worker', title='确定调研方向',
                humanAction='优先调研哪条路线？', decisionOptions=['路线 A', '路线 B'])
    data['inbox'] = [task]
    data['tasks'].insert(0, task)
    data['stats'].update(inbox=1, attention=1, total=2)
    route.fulfill(response=response, json=payload)


def check(page, url, base):
    sign_in(page, url)
    origin = url.split('/?')[0]
    page.get_by_role('button', name='Superagent', exact=True).click()
    panel = page.locator('.corilo-sa')

    def button(name):
        return panel.get_by_role('button', name=name, exact=True)

    expect(panel.get_by_role('tab')).to_have_count(3)
    quick_input = panel.locator('.corilo-sa-quick-ask input')
    expect(quick_input).to_be_visible()

    # Add an ongoing goal with a progress note, plus a second goal to mark done
    button('添加关注').click()
    goal_form = panel.locator('.corilo-sa-goal-form')
    expect(goal_form).to_be_visible()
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
    expect(temp_goal).to_have_count(0)
    expect(goal_card).to_be_visible()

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
    page.get_by_role('button', name='Superagent', exact=True).click()
    panel = page.locator('.corilo-sa')
    expect(panel.locator('.corilo-sa-header')).to_contain_text('已暂停')
    expect(button('恢复调度')).to_be_visible()

    row = panel.locator('.corilo-sa-row-title').get_by_role('button', name=task_title)
    expect(row).to_be_visible()
    for key in ('Enter', 'Space'):
        row.press(key)
        expect(page.get_by_role('dialog', name=task_title)).to_be_visible()
        page.keyboard.press('Escape')
        expect(row).to_be_focused()

    page.route('**/api/corilo-superagent/overview', blocked_overview)
    page.reload()
    page.get_by_role('button', name='Superagent', exact=True).click()
    panel = page.locator('.corilo-sa')
    expect(panel.locator('.corilo-sa-header')).to_contain_text('主会话已归档')
    expect(button('切换主 Session')).to_be_visible()
    inbox = panel.locator('.corilo-sa-inbox')
    expect(inbox).to_contain_text('优先调研哪条路线？')
    expect(inbox.get_by_role('button', name='路线 A')).to_be_visible()
    expect(inbox.get_by_role('button', name='打开 Worker')).to_be_visible()
    expect(inbox.get_by_role('button', name='确定调研方向')).to_have_attribute('aria-haspopup', 'dialog')
    active_group = panel.locator('.corilo-sa-group[data-state="active"]')
    assert inbox.bounding_box()['y'] < active_group.bounding_box()['y']
    check_layout(page, panel)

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

    check_touch(page, url)
    check_session_activity(page)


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
    page.get_by_role('button', name='Superagent', exact=True).click()
    page.get_by_role('button', name='打开主 Session', exact=True).click()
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
    expect(tutor).not_to_have_accessible_name(re.compile('SuperAgent 后台任务'))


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
        entry = touch.get_by_role('button', name='Superagent', exact=True)
        entry.tap()
        panel = touch.locator('.corilo-sa')
        expect(panel.get_by_role('button', name='Create Main Session')).to_be_visible()
        expect(panel.get_by_role('button', name='Add Goal', exact=True)).to_be_visible()
        check_layout(touch, panel, touch=True)
        quick_input = panel.locator('.corilo-sa-quick-ask input')
        expect(quick_input).to_be_visible()
        expect(quick_input).to_have_css('font-size', '16px')
        assert quick_input.evaluate('el => el.scrollWidth <= el.clientWidth')
        assert not errors, errors
    finally:
        context.close()


def check_layout(page, panel, *, touch=False):
    for width, height in [(1250, 800), (768, 900), (390, 844), (320, 680)]:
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

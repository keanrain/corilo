"""Exercise SuperAgent in the same disposable DSH Web used by the integration suite."""
from pathlib import Path
import re
import sys

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'packages/learn-anything/test/browser'))
from tutor_host import sign_in, web_profile


def blocked_overview(route):
    # Render a blocked Worker without actually starting a Worker or calling a model.
    response = route.fetch()
    payload = response.json()
    data = payload['value']
    data['masterArchived'] = True
    task = dict(data['tasks'][0], id='test-decision', status='waiting_human',
                workerSessionId='test-worker', title='确定调研方向',
                humanAction='优先调研哪条路线？', decisionOptions=['路线 A', '路线 B'])
    data['inbox'] = [task]
    data['tasks'].insert(0, task)
    data['stats'].update(inbox=1, attention=1, total=2)
    route.fulfill(response=response, json=payload)


def check(page, url, base):
    sign_in(page, url)
    page.get_by_role('button', name='Superagent', exact=True).click()
    panel = page.locator('.corilo-sa')

    def button(name):
        return panel.get_by_role('button', name=name, exact=True)

    binding = panel.locator('.corilo-sa-binding')
    expect(binding).to_contain_text('工作区 · Assistant')
    expect(binding.locator('code')).to_be_hidden()
    binding.locator('summary').press('Enter')
    expect(binding.locator('code')).to_be_visible()
    expect(binding.locator('code')).to_have_text(str(base / 'coordinator'))
    binding.locator('summary').press('Space')
    first = button('派发第一项任务')
    expect(first).to_be_visible()
    filters = panel.get_by_role('group', name='任务筛选')
    filters.get_by_role('button', name=re.compile('待处理')).click()
    expect(panel.locator('.corilo-sa-empty')).to_contain_text('这里暂无待处理任务')
    expect(first).to_have_count(0)
    button('查看全部任务').click()
    expect(filters.get_by_role('button', name=re.compile('全部'))).to_be_focused()

    # Pause before dispatch. The task and detail below use the real API.
    button('暂停调度').click()
    expect(button('恢复调度')).to_be_visible()
    first.press('Enter')
    dispatch = page.get_by_role('dialog', name='快速派发')
    title = dispatch.locator('input[data-initial-focus]')
    expect(title).to_be_focused()
    page.keyboard.press('Escape')
    expect(first).to_be_focused()
    first.press('Space')
    task = '整合调研记录 ' + 'CoriloResearch' * 8
    title.fill(task)
    dispatch.locator('textarea').fill('验证长标题可读且能够通过键盘打开详情。')
    dispatch.get_by_role('button', name='派发任务').click()
    row = panel.locator('.corilo-sa-row-title').get_by_role('button', name=task)
    expect(row).to_be_visible()
    button('依赖图').press('Tab')
    expect(row).to_be_focused()
    for key in ('Enter', 'Space'):
        row.press(key)
        expect(page.get_by_role('dialog', name=task)).to_be_visible()
        page.keyboard.press('Escape')
        expect(row).to_be_focused()
    button('依赖图').click()
    expect(panel.locator('.corilo-sa-dag-node')).to_contain_text(task)
    button('列表').click()

    page.route('**/api/corilo-superagent/overview', blocked_overview)
    button('刷新').click()
    expect(binding).to_contain_text('主会话已归档')
    expect(button('切换主 Session')).to_be_visible()
    inbox = panel.locator('.corilo-sa-inbox')
    expect(inbox).to_contain_text('优先调研哪条路线？')
    expect(inbox.get_by_role('button', name='路线 A')).to_be_visible()
    expect(inbox.get_by_role('button', name='打开 Worker')).to_be_visible()
    expect(inbox.get_by_role('button', name='确定调研方向')).to_have_attribute('aria-haspopup', 'dialog')
    expect(panel.locator('.corilo-sa-rows .sa-task-link').first).to_have_text(task)
    stats = panel.locator('.corilo-sa-telemetry')
    assert inbox.bounding_box()['y'] < stats.bounding_box()['y']
    check_layout(page, panel)
    narrow_dialog = button('快速派发')
    narrow_dialog.press('Enter')
    expect(title).to_be_focused()
    page.keyboard.press('Escape')
    expect(narrow_dialog).to_be_focused()
    tabs = panel.get_by_role('tab')
    tabs.first.press('End')
    expect(tabs.last).to_be_focused()
    expect(panel.locator('.corilo-sa-form')).to_be_visible()
    expect(tabs.last).to_have_attribute('aria-selected', 'true')
    tabs.last.press('ArrowLeft')
    expect(tabs.nth(2)).to_be_focused()
    expect(panel.locator('.corilo-sa-memory-card')).to_be_visible()
    tabs.nth(2).press('ArrowLeft')
    expect(tabs.nth(1)).to_be_focused()
    expect(panel.locator('.corilo-sa-playbooks')).to_be_visible()
    tabs.nth(1).press('Home')
    expect(tabs.first).to_be_focused()

    check_touch(page, url)


def unbound_overview(route):
    response = route.fetch()
    payload = response.json()
    payload['value'].update(masterSessionId=None, masterLocation=None)
    route.fulfill(response=response, json=payload)


def check_touch(page, url):
    # Reuse only the disposable DSH cookies, leaving browser layout and locale settings fresh.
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
        expect(panel.get_by_role('button', name='Resume')).to_be_visible()
        expect(panel.locator('.corilo-sa-binding')).to_have_text('No Main Session bound')
        expect(panel.get_by_role('button', name='Create Main Session')).to_be_visible()
        check_layout(touch, panel, touch=True)
        panel.get_by_role('button', name='Dispatch', exact=True).tap()
        dialog = touch.get_by_role('dialog', name='Dispatch')
        expect(dialog).to_be_visible()
        expect(dialog).to_have_css('animation-name', 'none')
        expect(dialog.locator('input[data-initial-focus]')).to_have_css('font-size', '16px')
        assert dialog.evaluate('el => el.scrollWidth <= el.clientWidth')
        touch.keyboard.press('Escape')
        expect(dialog).to_have_count(0)
        assert not errors, errors
    finally:
        context.close()


def check_layout(page, panel, *, touch=False):
    for width, height in [(1250, 800), (768, 900), (390, 844), (320, 680)]:
        page.set_viewport_size({'width': width, 'height': height})
        expect(panel.locator('.sa-pause')).to_be_visible()
        header = panel.locator('.corilo-sa-title-line')
        heading = header.locator('h1').bounding_box()
        refresh = header.locator('.sa-icon-btn').bounding_box()
        assert abs(heading['y'] + heading['height']/2 - refresh['y'] - refresh['height']/2) < 2
        assert header.locator('[role="status"]').bounding_box()['height'] < 30
        stats = panel.locator('.corilo-sa-telemetry')
        expected = 2 if width < 640 else 4
        assert stats.evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length") == expected
        overflow = panel.evaluate("""root => [root, ...root.querySelectorAll(
          '.corilo-sa-header,.corilo-sa-tabs,.corilo-sa-body,.corilo-sa-row,.corilo-sa-inbox-card,.sa-task-link'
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

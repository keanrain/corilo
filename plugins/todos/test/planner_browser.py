"""The standalone example must expose the full Planner on first launch."""
from datetime import UTC, datetime, timedelta
import json
from urllib.parse import urljoin

from playwright.sync_api import expect
from browser_host import planner_page


def exercise(page):
    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    def view(name):
        page.locator(f'.planner-sidebar button[data-view="{name}"]').click()

    title = '合成验证任务'
    quick = page.get_by_role('textbox', name='快速添加任务', exact=True)
    quick.fill(title)
    quick.press('Enter')
    button(title).click()
    form = page.get_by_role('form', name='事项详情')
    expect(form.get_by_label('标题', exact=True)).to_have_value(title)
    updates = '**/api/corilo-todos/v2/tasks/update'
    page.route(updates, lambda route: route.fulfill(status=503))
    form.get_by_label('说明', exact=True).fill('详情内容')
    form.get_by_role('button', name='关闭详情', exact=True).click()
    expect(form.get_by_role('alert')).to_contain_text('连接失败')
    expect(form.get_by_label('说明', exact=True)).to_have_value('详情内容')
    page.unroute(updates)
    form.get_by_role('button', name='关闭详情', exact=True).click()
    expect(form).to_have_count(0)
    page.get_by_role('checkbox', name='完成：' + title).click()
    view('done')
    page.get_by_role('checkbox', name='恢复：' + title).click()
    view('all')
    button(title).click()
    expect(form.get_by_label('说明', exact=True)).to_have_value('详情内容')
    form.get_by_role('button', name='关闭详情', exact=True).click()

    button('新建清单').click()
    dialog = page.get_by_role('dialog', name='新建清单')
    dialog.get_by_label('清单名称').fill('验证清单')
    dialog.get_by_role('button', name='添加', exact=True).click()
    expect(page.locator('.planner-sidebar')).to_contain_text('验证清单')
    view('calendar')
    expect(page.locator('.fc .fc-event').filter(has_text=title).first).to_be_visible()
    # A reminder set by another authenticated client appears in this same library.
    api = urljoin(page.url, '/api/corilo-todos/v2/')
    identity = page.request.post(api + 'identity', data={}).json()['value']
    due = (datetime.now(UTC) + timedelta(hours=1)).strftime('%Y-%m-%dT%H:%M:%SZ')
    result = page.request.post(api + 'tasks/create', headers={'x-corilo-todos-id': identity['id']},
                               data={'value': {'title': '即将提醒', 'reminderAt': due}}).json()
    assert result['ok'], result
    view('reminders')
    expect(page.locator('.planner-reminders-view [data-upcoming]')).to_contain_text('即将提醒')
    page.locator('.planner-brand-actions summary').click()
    with page.expect_download() as pending:
        button('导出').click()
    data = json.loads(pending.value.path().read_text())
    assert data['format'] == 3
    tasks = {task['title']: task for task in data['tasks']}
    assert tasks[title]['status'] == 'open' and tasks[title]['body'] == '详情内容'
    assert tasks['即将提醒']['reminderAt'] == due
    assert data['lists'][0]['name'] == '验证清单'

    view('all')
    page.set_viewport_size({'width': 390, 'height': 844})
    expect(button('新建任务')).to_be_visible()
    expect(button(title)).to_be_visible()
    button('打开清单栏').click()
    view('calendar')
    expect(page.locator('.fc')).to_be_visible()


with planner_page() as page:
    exercise(page)
with planner_page(missing_identity=True) as page:
    expect(page.get_by_role('alert').filter(has_text='任务连接失败')).to_be_visible()
    expect(page.get_by_role('textbox', name='快速新增待办')).to_have_count(0)

print('PASS Planner default, tasks, lists, calendar, reminders, export, narrow layout, identity failure')

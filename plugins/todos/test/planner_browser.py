"""The standalone example must expose the full Planner on first launch."""
from datetime import UTC, datetime, timedelta
import json
from urllib.parse import urljoin
from uuid import uuid4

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
                               data={'value': {'title': '即将提醒', 'reminderAt': due}, 'requestId': str(uuid4())}).json()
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


def check_contrast(page):
    # Let Chromium composite translucent foregrounds/backgrounds before measuring WCAG luminance.
    for scheme in ['light', 'dark']:
        page.emulate_media(color_scheme=scheme)
        ratios = page.locator('.corilo-planner').evaluate("""async root => {
            await new Promise(requestAnimationFrame);
            await Promise.allSettled(root.getAnimations({ subtree: true })
                .filter(a => a instanceof CSSTransition).map(a => a.finished));
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
            const luminance = () => {
                const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, x => {
                    const n = x / 255;
                    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const ratio = (selector, pseudo = null, prop = 'color') => {
                const el = root.querySelector(selector);
                const ancestors = [];
                for (let node = el; node; node = node.parentElement) ancestors.unshift(node);
                for (const node of ancestors) paint(getComputedStyle(node).backgroundColor);
                const bg = luminance();
                paint(getComputedStyle(el, pseudo)[prop]);
                const fg = luminance();
                return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
            };
            return {
                title: ratio('.planner-heading h1'),
                sidebar: ratio('.planner-side-heading'),
                active: ratio('.planner-side-nav button[aria-pressed=true]'),
                placeholder: ratio('.planner-quick-add input', '::placeholder'),
                overdue: ratio('.planner-task-time[data-overdue]'),
                checkbox: ratio('li[data-priority=normal] .planner-task-check', '::before', 'borderTopColor')
            };
        }""")
        print(scheme, {key: round(value, 2) for key, value in ratios.items()})
        for key, value in ratios.items():
            assert value >= (3 if key == 'checkbox' else 4.5), (key, value)
    page.emulate_media(color_scheme='light')


def exercise_interactions(page):
    api = urljoin(page.url, '/api/corilo-todos/v2/')
    identity = page.request.post(api + 'identity', data={}).json()['value']

    def create(path, data):
        if path == 'tasks/create':
            data = {**data, 'requestId': str(uuid4())}
        result = page.request.post(api + path, headers={'x-corilo-todos-id': identity['id']}, data=data).json()
        assert result['ok'], result
        return result['value']

    def view(name):
        page.locator(f'.planner-sidebar button[data-view="{name}"]').click()

    def resize(width):
        page.set_viewport_size({'width': width, 'height': 800})

    resize(1250)
    title = '整理访谈归档资料' + ('CoriloResearch' * 14)[:192]
    source = '交互研究' + 'Corilo' * 16
    list_id = create('lists/create', {'name': source})['id']
    now = datetime.now(UTC)
    start = (now - timedelta(days=3)).strftime('%Y-%m-%dT12:30:05Z')
    end = (now - timedelta(days=2)).strftime('%Y-%m-%dT12:30:05Z')
    item = create('tasks/create', {'value': {
        'title': title, 'listId': list_id, 'priority': 'urgent', 'allDay': False,
        'startAt': start, 'endAt': end, 'reminderAt': start,
    }})
    create('tasks/create', {'value': {'title': '一'}})
    for n in range(16):
        create('tasks/create', {'value': {'title': f'整理笔记 {n}'}})
    view('all')
    row = page.locator(f'.planner-task-rows [data-task-id="{item["id"]}"]')
    trigger = row.get_by_role('button', name=title, exact=True)
    expect(trigger).to_be_visible()
    expect(row.locator('time[data-overdue]')).to_contain_text('+1天')
    expect(row.locator('.planner-task-list-name')).to_have_attribute('title', source)
    expect(row.locator('.planner-task-bell')).to_be_visible()

    def geometry(stacked):
        info = row.evaluate("""el => {
            const rect = cls => el.querySelector('.planner-task-' + cls).getBoundingClientRect();
            const title = rect('title'), meta = rect('meta'), hit = rect('check');
            const box = el.querySelector('.planner-task-check');
            return {
                width: el.clientWidth, title: title.width, height: title.height, stacked: meta.top >= title.bottom,
                overflow: el.scrollWidth - el.clientWidth, icon: getComputedStyle(box, '::before').width,
                hit: [hit.width, hit.height], separate: hit.right <= rect('open').left
            };
        }""")
        assert info['overflow'] == 0 and info['stacked'] == stacked, info
        assert info['separate'] and min(info['hit']) >= 44 and info['icon'] == '18px', info
        if stacked:
            assert info['title'] >= info['width'] - 68 and 35 < info['height'] <= 42, info
        else:
            assert info['height'] < 23, info

    geometry(False)
    check_contrast(page)
    quick_date = page.locator('.planner-quick-date-btn')
    quick_date.press('Enter')
    expect(page.locator('.planner-quick-popover')).to_have_css('animation-name', 'none')
    expect(page.locator('.planner-quick-popover button').first).to_be_focused()
    page.keyboard.press('Escape')
    expect(quick_date).to_be_focused()
    quick_date.click()
    page.keyboard.press('Escape')
    expect(page.locator('.planner-quick-popover')).to_have_count(0)
    sort = page.locator('.planner-sort-toggle')
    sort.press('Enter')
    expect(page.locator('.planner-sort-menu [aria-checked=true]')).to_be_focused()
    page.keyboard.press('Escape')
    expect(sort).to_be_focused()

    page.locator('.planner-search-toggle').press('Enter')
    search = page.locator('.planner-search input')
    search.fill('整理')
    search.press('Enter')
    expect(page.locator('.planner-task-open')).to_have_count(17)
    trigger.scroll_into_view_if_needed()
    scroll = page.locator('.planner-card-scroll')
    position = scroll.evaluate('el => el.scrollTop')
    assert position > 0
    trigger.press('Enter')
    editor = page.locator('.planner-editor')
    expect(editor).to_be_visible()
    geometry(True)
    dates = editor.locator('[data-property=dates]')
    dates.click()
    outer = editor.locator('.planner-floating-dates')
    inner = outer.locator('.planner-date-popover')
    expect(outer).to_have_css('animation-name', 'plannerPopIn')
    expect(inner).to_have_css('animation-name', 'none')
    expect(inner).to_contain_text('+1天')
    for panel in (inner, editor):
        assert panel.evaluate('el => el.scrollWidth <= el.clientWidth')
    inner.get_by_role('button', name='确定', exact=True).click()
    expect(outer).to_have_count(0)
    dates.press('Enter')
    expect(outer).to_have_css('animation-name', 'none')
    expect(inner.locator('[role="tab"][aria-selected=true]')).to_be_focused()
    page.keyboard.press('Escape')
    expect(dates).to_be_focused()
    page.keyboard.press('Escape')
    expect(editor).to_have_count(0)
    expect(trigger).to_be_focused()
    expect(page.locator('.planner-filter-chip-text')).to_have_text('整理')
    assert abs(scroll.evaluate('el => el.scrollTop') - position) <= 1
    page.locator('.planner-filter-chip-clear').click()
    single = page.get_by_role('button', name='一', exact=True)
    expect(single).to_be_visible()

    for width in [768, 390, 320]:
        resize(width)
        expect(page.locator('.planner-fab')).to_be_visible()
        geometry(row.evaluate('el => el.clientWidth <= 510'))
    page.emulate_media(reduced_motion='reduce', color_scheme='dark')
    trigger.click()
    dates.click()
    expect(outer).to_have_css('animation-name', 'none')
    expect(inner).to_be_in_viewport(ratio=1)
    page.keyboard.press('Escape')
    editor.locator('.planner-editor-close').click()

    checkbox = row.get_by_role('checkbox')
    checkbox.click(position={'x': 3, 'y': 3})
    expect(editor).to_have_count(0)
    toast = page.locator('.planner-toast[data-kind=undo]')
    undo = toast.locator('.planner-toast-action')
    expect(undo).to_be_in_viewport(ratio=1)
    expect(toast.locator('.planner-toast-time')).to_be_visible()
    assert toast.evaluate('el => el.clientWidth >= el.scrollWidth')
    undo.hover()
    undo.focus()
    page.mouse.move(2, 2)
    expect(toast).to_have_attribute('data-paused', 'true')
    undo.press('Enter')
    expect(checkbox).to_have_attribute('aria-checked', 'false')
    page.emulate_media(reduced_motion='no-preference', color_scheme='light')
    resize(1250)
    more = row.locator('.planner-row-actions button').last
    more.scroll_into_view_if_needed()
    more.focus()
    expect(more).to_be_in_viewport(ratio=1)
    more.press('Enter')
    menu = page.locator('.planner-context-menu')
    expect(menu).to_be_visible()
    page.keyboard.press('Escape')
    expect(more).to_be_focused()
    more.press('Enter')
    menu.get_by_text('删除任务', exact=True).click()
    expect(trigger).to_have_count(0)
    page.locator('.planner-brand-actions summary').click()
    page.locator('.planner-brand-menu').get_by_text('回收站', exact=True).click()
    trash = page.locator('.planner-trash-rows li').filter(has_text=title)
    expect(trash).to_be_visible()
    trash.get_by_role('button', name='恢复', exact=True).click()
    expect(trash).to_have_count(0)
    view('all')
    expect(trigger).to_be_visible()

    view('calendar')
    task = page.locator('.planner-calendar-tasks [data-title="一"]')
    day = page.locator('.fc-daygrid-day.fc-day-today')
    task.drag_to(day)
    expect(day.locator('.fc-event').filter(has_text='一').first).to_be_visible()


def exercise_accessibility(page):
    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    def resize(width):
        page.set_viewport_size({'width': width, 'height': 840})

    # Dialog navigation stays within the current modal and returns to the invoker.
    summary = page.locator('.planner-brand-actions summary')
    summary.click()
    button('快捷键').click()
    shortcuts = page.locator('.planner-shortcuts-dialog')
    expect(shortcuts.locator('button')).to_be_focused()
    page.keyboard.press('Tab')
    expect(shortcuts.locator('button')).to_be_focused()
    page.keyboard.press('Escape')
    expect(summary).to_be_focused()

    create = button('新建清单')
    create.click()
    dialog = page.locator('.planner-list-modal')
    name = dialog.get_by_label('清单名称')
    expect(name).to_be_focused()
    name.fill('例行写作练习')
    dialog.locator('button').first.press('Shift+Tab')
    expect(dialog.get_by_role('button', name='添加')).to_be_focused()
    page.keyboard.press('Tab')
    expect(dialog.locator('button').first).to_be_focused()
    page.keyboard.press('Escape')
    expect(create).to_be_focused()
    # A reopened form must be empty at first focus, before any deferred effects run.
    page.evaluate('''() => {
        document.addEventListener('focusin', function capture(event) {
            if (!event.target.matches('.planner-list-modal input')) return
            event.target.dataset.initialName = event.target.value
            document.removeEventListener('focusin', capture)
        })
    }''')
    create.click()
    expect(name).to_have_attribute('data-initial-name', '')
    name.fill('例行写作练习')
    expect(name).to_have_value('例行写作练习')
    dialog.get_by_role('button', name='添加').click()
    heading = page.locator('.planner-heading')
    title = heading.locator('h1')
    expect(title).to_have_text('例行写作练习')

    more = page.locator('.planner-side-list-row .planner-list-more-btn').first
    more.press('Enter')
    button('删除清单').click()
    confirm = page.locator('.planner-confirm-dialog')
    expect(confirm).to_contain_text('例行写作练习')
    expect(confirm.get_by_role('button', name='取消')).to_be_focused()
    page.keyboard.press('Escape')
    expect(more).to_be_focused()

    quick = page.locator('.planner-quick-add input')
    quick.fill('练习文章')
    quick.press('Enter')
    editor = page.locator('.planner-editor')
    editor.locator('.planner-editor-close').click()

    # A wide touch device never needs hover to reveal item or list actions.
    assert page.evaluate("matchMedia('(pointer: coarse)').matches")
    actions = page.locator('.planner-row-actions').first
    expect(actions).to_have_css('opacity', '1')
    expect(quick).to_have_css('font-size', '16px')
    for target in [actions.locator('button').last, more]:
        expect(target).to_be_in_viewport(ratio=1)
        assert target.evaluate('el => el.offsetWidth >= 44 && el.offsetHeight >= 44')
    actions.locator('button').last.tap()
    expect(page.locator('.planner-context-menu')).to_be_visible()
    page.keyboard.press('Escape')
    page.locator('.planner-search-toggle').click()
    search = page.locator('.planner-search input')
    search.fill('练习文章')
    search.press('Enter')
    expect(page.locator('.planner-filter-chip')).to_be_visible()
    for scheme in ['light', 'dark']:
        page.emulate_media(color_scheme=scheme)
        for width in [320, 360, 390]:
            resize(width)
            expect(page.locator('.planner-fab')).to_be_visible()
            assert title.evaluate('el => el.clientWidth >= el.scrollWidth && el.clientWidth > 70')
            assert heading.evaluate('el => el.clientWidth >= el.scrollWidth')
            assert heading.locator('button').evaluate_all("""els => els.every(el =>
                el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0)""")
    resize(320)
    page.locator('.planner-fab').click()
    expect(editor).to_be_visible()
    for field in editor.locator('textarea').all():
        expect(field).to_have_css('font-size', '16px')
    editor.locator('[data-property=dates]').click()
    date = editor.locator('.planner-date-popover')
    date.locator('[role=tab]').last.click()
    select = date.locator('select').first
    expect(select).to_have_css('font-size', '16px')
    select.press('Escape')
    expect(date).to_be_visible()
    date.locator('[role=tab]').last.press('Escape')
    expect(date).to_have_count(0)
    expect(editor.locator('[data-property=dates]')).to_be_focused()
    page.keyboard.press('Escape')
    expect(editor).to_have_count(0)
    resize(1480)
    page.emulate_media(color_scheme='light')

    # Nonempty lists remain protected by the server after confirmation.
    more.press('Enter')
    button('删除清单').click()
    button('确认删除').click()
    expect(confirm.get_by_role('alert')).to_contain_text('清单内仍有任务')
    button('取消').click()
    create.click()
    name.fill('临时空清单')
    dialog.get_by_role('button', name='添加').click()
    expect(title).to_have_text('临时空清单')
    temporary = page.locator('.planner-side-list-row').filter(has_text='临时空清单')
    temporary.locator('.planner-list-more-btn').press('Enter')
    button('删除清单').click()
    button('确认删除').click()
    expect(temporary).to_have_count(0)
    expect(confirm).to_have_count(0)


def exercise_write_guards(page):
    # Pause the first write at the network boundary. A second keypress or a
    # direct requestSubmit must not race it, even before a response arrives.
    api = urljoin(page.url, '/api/corilo-todos/v2/')
    identity = page.request.post(api + 'identity', data={}).json()['value']
    headers = {'x-corilo-todos-id': identity['id']}
    create = api + 'tasks/create'
    empty = api + 'tasks/empty-trash'
    pending = []
    page.route(create, lambda route: pending.append(route))
    quick = page.get_by_role('textbox', name='快速添加任务', exact=True)
    editor = page.locator('.planner-editor')
    quick.fill('快速录入测试')
    quick.dispatch_event('compositionstart')
    quick.evaluate('el => el.form.requestSubmit()')
    expect(page.locator('.planner-quick-enter')).to_be_enabled()
    assert not pending
    quick.dispatch_event('compositionend')
    with page.expect_request(create):
        quick.press('Enter')
    quick.press('Enter')
    quick.evaluate('el => el.form.requestSubmit()')
    expect(page.locator('.planner-quick-enter')).to_be_disabled()
    assert len(pending) == 1
    pending.pop().fulfill(status=503)
    expect(page.locator('.planner-floating-alert')).to_contain_text('连接失败')
    expect(quick).to_have_value('快速录入测试')
    with page.expect_request(create):
        quick.press('Enter')
    expect(page.locator('.planner-quick-enter')).to_be_disabled()
    pending.pop().continue_()
    expect(editor).to_be_visible()
    expect(quick).to_have_value('')
    editor.locator('.planner-editor-close').click()

    page.locator('.planner-sidebar button[data-view="calendar"]').click()
    page.locator('.planner-calendar-add').click()
    title = editor.get_by_label('标题', exact=True)
    title.fill('编辑器录入测试')
    title.dispatch_event('compositionstart')
    editor.evaluate('el => el.requestSubmit()')
    expect(editor.locator('button[type=submit]')).to_be_enabled()
    assert not pending
    title.dispatch_event('compositionend')
    with page.expect_request(create):
        title.press('Enter')
    title.press('Enter')
    title.press('Control+Enter')
    editor.evaluate('el => el.requestSubmit()')
    expect(editor.locator('button[type=submit]')).to_be_disabled()
    assert len(pending) == 1
    pending.pop().fulfill(status=503)
    expect(editor.get_by_role('alert')).to_contain_text('连接失败')
    expect(title).to_have_value('编辑器录入测试')
    page.unroute(create)
    title.press('Enter')
    expect(editor).to_have_count(0)
    tasks = page.request.post(api + 'export', headers=headers, data={}).json()['value']['tasks']
    assert sorted(t['title'] for t in tasks) == sorted(['快速录入测试', '编辑器录入测试'])

    patch = {'deletedAt': datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')}
    assert page.request.post(api + 'tasks/update', headers=headers,
                             data={'id': tasks[0]['id'], 'patch': patch}).json()['ok']
    page.locator('.planner-brand-actions summary').click()
    page.locator('.planner-brand-menu').get_by_text('回收站', exact=True).click()
    purge = page.locator('.planner-trash-rows .planner-overflow-danger').first
    purge.click()
    single = page.get_by_role('dialog', name='彻底删除')
    expect(single).to_contain_text(tasks[0]['title'])
    expect(single.get_by_role('button', name='取消')).to_be_focused()
    single.locator('button').last.press('Tab')
    expect(single.locator('button').first).to_be_focused()
    page.keyboard.press('Escape')
    expect(purge).to_be_focused()
    assert len(page.request.post(api + 'export', headers=headers, data={}).json()['value']['tasks']) == 2
    page.get_by_role('button', name='清空回收站', exact=True).click()
    dialog = page.get_by_role('dialog', name='清空回收站')
    confirm = dialog.get_by_role('button', name='确认清空')
    page.route(empty, lambda route: pending.append(route))
    with page.expect_request(empty):
        confirm.click()
    confirm.evaluate('el => el.click()')
    page.keyboard.press('Escape')
    page.locator('.planner-modal-backdrop').dispatch_event('pointerdown')
    expect(dialog).to_be_visible()
    expect(confirm).to_be_disabled()
    expect(dialog.get_by_role('button', name='取消')).to_be_disabled()
    assert len(pending) == 1
    pending.pop().fulfill(status=503)
    expect(dialog.get_by_role('alert')).to_contain_text('连接失败')
    expect(confirm).to_be_enabled()
    page.unroute(empty)
    confirm.click()
    expect(dialog).to_have_count(0)
    expect(page.locator('.planner-trash-rows li')).to_have_count(0)
    remaining = page.request.post(api + 'export', headers=headers, data={}).json()['value']['tasks']
    assert [t['id'] for t in remaining] == [tasks[1]['id']]

    assert page.request.post(api + 'tasks/update', headers=headers,
                             data={'id': tasks[1]['id'], 'patch': patch}).json()['ok']
    page.locator('.planner-brand-actions summary').click()
    page.locator('.planner-brand-menu').get_by_text('回收站', exact=True).click()
    purge.click()
    single.get_by_role('button', name='确认删除').click()
    expect(single).to_have_count(0)
    assert page.request.post(api + 'export', headers=headers, data={}).json()['value']['tasks'] == []


def exercise_snapshot_guard(page):
    api = urljoin(page.url, '/api/corilo-todos/v2/')
    identity = page.request.post(api + 'identity', data={}).json()['value']
    headers = {'x-corilo-todos-id': identity['id']}

    def post(method, args):
        if method == 'tasks/create':
            args = {**args, 'requestId': str(uuid4())}
        result = page.request.post(api + method, headers=headers, data=args).json()
        assert result['ok'], result
        return result['value']

    deleted = datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')
    first, second = [post('tasks/create', {'value': {
        'title': name, 'priority': priority, 'deletedAt': deleted,
    }}) for name, priority in [('第一条', 'urgent'), ('第二条', 'normal')]]
    # An older page can send an empty body. It has not confirmed this set of tasks.
    legacy = page.request.post(api + 'tasks/empty-trash', headers=headers, data={}).json()
    assert legacy['error']['code'] == 'schedule/400'
    assert {task['id'] for task in post('tasks/list', {'view': 'trash'})['items']} == {first['id'], second['id']}
    page.locator('.planner-brand-actions summary').click()
    page.locator('.planner-brand-menu').get_by_text('回收站', exact=True).click()
    empty = page.get_by_role('button', name='清空回收站', exact=True)
    rows = page.locator('.planner-trash-rows li')
    expect(rows).to_have_count(2)
    expect(empty).to_be_enabled()
    for strategy in ['query', 'priority']:
        page.locator('.planner-search-toggle').click()
        if strategy == 'query':
            search = page.locator('.planner-search input')
            search.fill('第一条')
        else:
            page.locator('.planner-priority-pills [data-priority=urgent]').click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('第一条')
        expect(empty).to_have_count(0)
        page.locator('.planner-search-footer button').click()
        expect(rows).to_have_count(2)
        expect(empty).to_be_enabled()

    dialog = page.get_by_role('dialog', name='清空回收站')
    confirm = dialog.get_by_role('button', name='确认清空')
    empty.click()
    expect(dialog).to_contain_text('全部 2 项')
    # Another client swaps one row while the count remains two.
    post('tasks/update', {'id': second['id'], 'patch': {'deletedAt': None}})
    third = post('tasks/create', {'value': {'title': '第三条', 'deletedAt': deleted}})
    with page.expect_response(api + 'tasks/empty-trash') as stale:
        confirm.click()
    assert stale.value.json()['error']['code'] == 'schedule/409'
    expect(dialog.get_by_role('alert')).to_contain_text('回收站内容已变化')
    expect(confirm).to_be_disabled()
    assert {task['id'] for task in post('tasks/list', {'view': 'trash'})['items']} == {first['id'], third['id']}
    dialog.get_by_role('button', name='取消').click()
    expect(rows.filter(has_text='第三条')).to_have_count(1)
    empty.click()
    confirm.click()
    expect(dialog).to_have_count(0)
    assert [task['id'] for task in post('export', {})['tasks']] == [second['id']]


def exercise_create_recovery(page):
    api = urljoin(page.url, '/api/corilo-todos/v2/')
    identity = page.request.post(api + 'identity', data={}).json()['value']
    headers = {'x-corilo-todos-id': identity['id']}
    create = api + 'tasks/create'
    quick = page.get_by_role('textbox', name='快速添加任务', exact=True)
    editor = page.locator('.planner-editor')
    title = editor.get_by_label('标题', exact=True)
    body = editor.get_by_label('说明', exact=True)
    ids = []
    page.on('request', lambda req: ids.append(req.post_data_json['requestId']) if req.url == create else None)

    def view(key):
        page.locator(f'.planner-sidebar button[data-view="{key}"]').click()

    def tasks():
        return page.request.post(api + 'export', headers=headers, data={}).json()['value']['tasks']

    def lose_response(route):
        # Commit in the real DSH service, then replace its successful reply with a transport failure.
        assert route.fetch().json()['ok']
        route.fulfill(status=503)

    view('today')
    for mode in ['quick', 'editor']:
        for changed in [False, True]:
            name = f'重试 {mode} {changed}'
            if mode == 'editor':
                view('calendar')
                page.locator('.planner-calendar-add').click()
                body.fill('已输入的说明')
            field = quick if mode == 'quick' else title
            field.fill(name)
            page.route(create, lose_response, times=1)
            field.press('Enter')
            alert = page.locator('.planner-floating-alert') if mode == 'quick' else editor.get_by_role('alert')
            expect(alert).to_contain_text('连接失败')
            expect(field).to_have_value(name)
            if mode == 'editor':
                expect(body).to_have_value('已输入的说明')
            assert len([task for task in tasks() if task['title'] == name]) == 1
            if changed:
                if mode == 'quick':
                    field.fill(name + ' 修改')
                else:
                    body.fill('修改后的说明')
            field.press('Enter')
            if mode == 'quick':
                expect(quick).to_have_value('')
                editor.locator('.planner-editor-close').click()
            expect(editor).to_have_count(0)
            matching = [task for task in tasks() if task['title'].startswith(name)]
            assert len(matching) == (2 if changed else 1), matching
            assert ids[-2] and ids[-1] and (ids[-2] != ids[-1]) == changed
            if changed and mode == 'editor':
                assert {task['body'] for task in matching} == {'已输入的说明', '修改后的说明'}
    assert len(set(ids)) == 6

    view('today')
    pending = []

    def hold_quick(name):
        quick.fill(name)
        page.route(create, lambda route: pending.append(route), times=1)
        with page.expect_request(create):
            quick.press('Enter')

    hold_quick('迟到的响应')
    page.locator('.planner-task-title').filter(has_text='重试 quick False').first.click()
    with page.expect_response(api + 'tasks/update'):
        title.fill('等待时修改标题')
        body.fill('等待时修改的正文')
    # Autosave finishes independently, before the pending create gets its response.
    expect(quick).to_have_value('迟到的响应')
    expect(body).to_be_focused()
    pending.pop().continue_()
    expect(quick).to_have_value('')
    expect(title).to_have_value('等待时修改标题')
    expect(body).to_have_value('等待时修改的正文')
    expect(body).to_be_focused()
    assert any(t['title'] == '等待时修改标题' and t['body'] == '等待时修改的正文' for t in tasks())
    editor.locator('.planner-editor-close').click()

    # Even returning to the same view cannot give a late request the editor back.
    hold_quick('切换视图后完成')
    view('all')
    view('today')
    pending.pop().continue_()
    expect(quick).to_have_value('')
    expect(editor).to_have_count(0)
    expect(page.locator('.planner-task-title').filter(has_text='切换视图后完成')).to_have_count(1)

    # A new unsaved editor is also independent from a previously submitted quick add.
    hold_quick('新建编辑器打开后完成')
    view('calendar')
    page.locator('.planner-calendar-add').click()
    title.fill('尚未提交的新草稿')
    body.fill('不要覆盖这段文字')
    with page.expect_response(create):
        pending.pop().continue_()
    expect(title).to_have_value('尚未提交的新草稿')
    expect(body).to_have_value('不要覆盖这段文字')
    expect(body).to_be_focused()
    title.press('Enter')
    expect(editor).to_have_count(0)
    persisted = {task['title']: task['body'] for task in tasks()}
    assert persisted['尚未提交的新草稿'] == '不要覆盖这段文字'
    assert persisted['新建编辑器打开后完成'] == ''

    # Losing the duplicate receipt is safe to retry. Once confirmed, the
    # next explicit duplication of the same source must create another task.
    view('today')
    source = '重试 quick True 修改'
    copy = source + ' (副本)'

    def duplicate():
        page.get_by_text(source, exact=True).first.click(button='right')
        page.get_by_role('menuitem', name='创建副本').click()

    page.route(create, lose_response, times=1)
    duplicate()
    expect(page.locator('.planner-floating-alert')).to_contain_text('连接失败')
    assert sum(task['title'] == copy for task in tasks()) == 1
    duplicate()
    expect(title).to_have_value(copy)
    assert ids[-1] == ids[-2]
    assert sum(task['title'] == copy for task in tasks()) == 1
    editor.locator('.planner-editor-close').click()
    duplicate()
    expect(title).to_have_value(copy)
    assert ids[-1] != ids[-2]
    assert sum(task['title'] == copy for task in tasks()) == 2


with planner_page() as page:
    exercise(page)
    exercise_interactions(page)
with planner_page(touch=True) as page:
    exercise_accessibility(page)
with planner_page() as page:
    exercise_write_guards(page)
    exercise_snapshot_guard(page)
    exercise_create_recovery(page)
with planner_page(missing_identity=True) as page:
    expect(page.get_by_role('alert').filter(has_text='任务连接失败')).to_be_visible()
    expect(page.get_by_role('textbox', name='快速新增待办')).to_have_count(0)

print('PASS Planner default, tasks, lists, calendar, reminders, export, responsive task rows, keyboard focus, narrow screens, tablet touch, undo, delete confirmations, trash, calendar drag, write guards, trash snapshots, lost replies, late creates and identity failure')

"""Run four production clients on one disposable DSH Web profile and a loopback model."""
from pathlib import Path
import sys

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'packages/learn-anything/test/browser'))
from tutor_host import open_learning, sign_in, web_profile


def check_panels(page, url, base):
    def click(name):
        page.get_by_role('button', name=name, exact=True).click()

    errors = []
    page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
    sign_in(page, url)
    learn_nav = page.locator('button:has([data-testid="learn-topics-nav-icon"])').first
    expect(learn_nav).to_be_visible()
    expect(page.locator('[data-testid="learn-topics-badge"]').first).to_contain_text('1')
    learn_nav.click()
    expect(page.locator('.la-topics-panel [data-topic-status="review"]').filter(has_text='SQL')).to_contain_text('今日保鲜 1 项')
    click('待办')
    field = page.get_by_role('textbox', name='快速添加任务')
    field.fill('DSH smoke task')
    field.press('Enter')
    task = page.locator('.planner-task-title').filter(has_text='DSH smoke task')
    expect(task).to_be_visible()
    click('日历')
    expect(page.locator('.fc')).to_be_visible()
    click('笔记')
    expect(page.locator('iframe').content_frame.locator('#sidebar')).to_be_visible()
    click('待办')
    page.locator('button[data-view="today"]').click()
    expect(task).to_be_visible()

    # Only the bound Main Session can resume from a learning summary.
    click('Superagent')
    sa_panel = page.locator('.corilo-sa')
    expect(sa_panel.get_by_role('button', name='打开主 Session', exact=True)).to_be_visible()
    expect(sa_panel.locator('.corilo-sa-quick-ask input')).to_be_visible()
    overview = page.request.post(
        url.split('/?')[0] + '/api/corilo-superagent/overview',
        headers={'content-type': 'application/json'},
        data={'status': 'all', 'limit': 20},
    ).json()
    assert overview['ok'], overview
    assert overview['value']['masterSessionId'] == 'bound-main', overview['value']
    assert overview['value']['masterLocation'] == {
        'cwd': str(base / 'coordinator'),
        'workspaces': ['Assistant'],
    }, overview['value']['masterLocation']
    click('打开主 Session')
    card = page.locator('.corilo-sa-chat-row').filter(has_text='SQL lab')
    expect(card).to_contain_text('已证实 0/2')
    expect(card).to_contain_text('待复习 1 项')
    endpoint = url.split('/?')[0] + '/api/corilo-superagent/learning/resume'
    denied = page.request.post(endpoint, data={
        'topicId': (base / 'topic').read_text(),
        'requestId': 'unauthorized', 'coordinatorSessionId': 'unbound-main',
    })
    assert denied.json()['ok'] is False
    assert denied.json()['error']['code'] == 'superagent/403', denied.text()
    with page.expect_response(endpoint) as opened:
        card.get_by_role('button', name='进入学习', exact=True).click()
    result = opened.value.json()['value']
    assert result['sessionId'] == 'tutor-flow' and not result['created'], result
    expect(page.locator('.la-chip')).to_contain_text('今日保鲜 1 项')
    panel = open_learning(page)
    expect(panel.locator('.la-progress')).to_have_text('已证实 0/2')
    # Only the visible next step flows into Planner, never the hidden clue or work paths.
    writes = []
    page.on('request', lambda req: writes.append(req) if req.url.endswith('/tasks/create') else None)
    add = panel.locator('[data-action="to-todos"]')
    add.click()
    title = panel.locator('[name="step-title"]')
    expect(title).to_have_value('Try the empty table')
    expect(title).to_be_focused()
    title.press('Escape')
    expect(add).to_be_focused()
    add.press('Enter')
    panel.get_by_role('button', name='取消', exact=True).click()
    expect(add).to_be_focused()
    assert not writes
    add.click()
    panel.locator('[name="step-title"]').fill('Review empty tables')
    panel.locator('[name="step-day"]').fill('2031-01-02')
    with page.expect_response(lambda r: r.url.endswith('/tasks/create')) as posted:
        panel.locator('[data-action="createTask"]').click()
    record = posted.value.json()['value']
    assert record['startAt'] == '2031-01-02' and record['allDay'] and record['reminderAt'] is None
    assert record['title'] == 'Review empty tables'
    assert record['body'] == '学习 · SQL lab · Counting visitors', record['body']
    expect(panel.locator('.la-handoff-result')).to_contain_text('2031-01-02')
    assert len(writes) == 1

    preview_record = page.locator('[data-action="preview-record"]').first
    expect(preview_record).to_have_text('查看与保存')
    preview_record.click()
    expect(panel.locator('[data-record="intuition"]')).to_have_text('Rows include guest orders.')
    expect(panel.locator('[name="intuition"], [data-action="save-note"]')).to_have_count(0)
    copy = panel.locator('[data-action="to-notes"]')
    filename = panel.locator('[name="copy-name"]')
    expect(filename).to_have_value('学习 · Counting visitors.md')
    expect(filename).to_be_focused()
    filename.press('Escape')
    expect(copy).to_be_focused()
    copy.press('Enter')
    expect(filename).to_be_focused()
    preview = panel.locator('.la-handoff pre').inner_text()
    assert 'Rows include guest orders.' in preview and 'Save this observation.' in preview
    assert '历史渐构' not in preview and '学习证据' not in preview and 'not saved' not in preview
    submit = panel.locator('[data-action="createNote"]')
    expect(submit).to_be_enabled()
    target = base / 'notes' / '学习 · Counting visitors.md'
    # A change in another pane after preview must not leave a stray copy.
    def stale_record(route):
        reply = route.fetch().json()
        reply['value']['revision'] = 'modified-elsewhere'
        route.fulfill(json=reply)
    page.route('**/api/learn-anything/note/read', stale_record)
    submit.click()
    expect(panel.locator('.la-handoff [role="alert"]')).to_contain_text('记录或关联已更新')
    assert not target.exists()
    page.unroute('**/api/learn-anything/note/read', stale_record)
    filename.press('Escape')
    copy.click()
    expect(filename).to_be_focused()
    target.write_text('existing content')
    submit.click()
    expect(panel.locator('.la-handoff [role="alert"]')).to_contain_text('已有同名笔记')
    assert target.read_text() == 'existing content'
    filename.fill('Visitor study.md')
    # A 5xx without a write lets the user recover the filename and preview, even after leaving the record.
    def interrupt_copy(route):
        if route.request.post_data_json.get('method') == 'namedCopy':
            route.fulfill(json={'ok': False, 'error': {'status': 503}})
        else:
            route.continue_()
    page.route('**/api/corilo-notes/workspace/fs', interrupt_copy)
    submit.click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('保存结果未确认')
    page.unroute('**/api/corilo-notes/workspace/fs', interrupt_copy)
    panel.locator('[data-view="map"]').click()
    panel.locator('[data-kp="count"]').click()
    panel.locator('[data-action="recover-draft"]').click()
    expect(filename).to_have_value('Visitor study.md')
    assert panel.locator('.la-handoff pre').inner_text() == preview
    submit.click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('Visitor study.md')
    assert (base / 'notes' / 'Visitor study.md').read_text() == preview
    # A later read reuses the stored link. A rename can be repaired without creating a new file.
    opened = panel.locator('[data-action="open-linked"]')
    expect(opened).to_be_visible()
    panel.locator('[data-view="map"]').click()
    panel.locator('[data-kp="count"]').click()
    expect(opened).to_be_visible()
    expect(copy).to_have_count(0)
    renamed = base / 'notes' / 'Visitor study renamed.md'
    (base / 'notes' / 'Visitor study.md').rename(renamed)
    opened.click()
    expect(panel.locator('.la-note-link [role="alert"]')).to_contain_text('找不到')
    panel.locator('[data-action="choose-link"]').click()
    panel.locator('[name="note-path"]').fill(renamed.name)
    panel.locator('[data-action="confirmLink"]').click()
    expect(panel.locator('.la-handoff-result')).to_contain_text(renamed.name)
    panel.locator('[data-action="choose-link"]').click()
    panel.locator('[data-action="unlink"]').click()
    expect(copy).to_be_visible()
    assert renamed.read_text() == preview

    # Lose the response after Notes has written the file. Linking the resulting
    # document must neither create a duplicate nor overwrite a later user edit.
    def lose_note_receipt(route):
        if route.request.post_data_json.get('method') != 'namedCopy':
            route.continue_()
            return
        committed = route.fetch().json()
        assert committed['ok'] and committed['value']['path'] == recovered.name
        route.fulfill(json={'ok': False, 'error': {'status': 503}})
    recovered = base / 'notes' / 'Visitor study recovered.md'
    copy.click()
    filename.fill(recovered.name)
    page.route('**/api/corilo-notes/workspace/fs', lose_note_receipt)
    submit.click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('保存结果未确认')
    page.unroute('**/api/corilo-notes/workspace/fs', lose_note_receipt)
    assert recovered.read_text() == preview
    recovered.write_text('User edit after the lost response')
    panel.locator('[data-action="choose-link"]').click()
    expect(panel.locator('[name="note-path"]')).to_have_value(recovered.name)
    panel.locator('[data-action="confirmLink"]').click()
    expect(opened).to_be_visible()
    expect(panel.locator('.la-handoff-result')).to_contain_text(recovered.name)
    assert recovered.read_text() == 'User edit after the lost response'
    assert list(recovered.parent.glob('Visitor study recovered*')) == [recovered]
    opened.click()
    expect(page.locator('iframe').content_frame.locator('#sidebar')).to_contain_text('Visitor study')
    click('Superagent')
    click('打开主 Session')
    expect(card).to_be_visible()
    # A lost receipt after a committed write must not trigger a second task.
    card.get_by_role('button', name='进入学习', exact=True).click()
    expect(page.locator('.la-chip')).to_be_visible()
    if not panel.is_visible():
        if page.locator('[data-sidebar-right-expand]:visible').count():
            page.locator('[data-sidebar-right-expand]:visible').click()
        entry = page.locator('[data-sidebar-right-guide-entry="corilo-learn"]')
        if entry.is_visible():
            entry.click()
    panel.locator('[data-view="map"]').click()
    add.click()
    panel.locator('[data-day="inbox"]').click()
    expect(panel.locator('[name="step-day"]')).to_have_value('')
    expect(panel.locator('.la-handoff')).to_contain_text('暂不排期')
    panel.locator('[name="step-title"]').fill('Inbox lesson')

    def lose_receipt(route):
        committed = route.fetch().json()
        assert committed['ok'] and committed['value']['startAt'] is None
        route.fulfill(json={'ok': False, 'error': {'code': 'schedule/503'}})

    page.route('**/api/corilo-todos/v2/tasks/create', lose_receipt)
    panel.locator('[data-action="createTask"]').click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('保存结果未确认')
    expect(panel.locator('[data-action="createTask"]')).to_have_count(0)
    page.unroute('**/api/corilo-todos/v2/tasks/create', lose_receipt)
    panel.locator('[data-action="recover-draft"]').click()
    expect(title).to_have_value('Inbox lesson')
    expect(panel.locator('[name="step-day"]')).to_have_value('')
    panel.locator('[data-action="createTask"]').click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('已放入收集箱')
    assert writes[1].post_data_json['requestId'] == writes[2].post_data_json['requestId']
    panel.locator('[data-action="open-destination"]').click()
    page.locator('button[data-view="inbox"]').click()
    expect(page.locator('.planner-task-title').filter(has_text='Inbox lesson')).to_have_count(1)
    assert len(writes) == 3
    assert not errors, errors


if __name__ == '__main__':
    with web_profile(all_plugins=True) as profile:
        check_panels(*profile)
    print('DSH Web passed for Planner quick add, calendar, Notes, SuperAgent and resuming a tutor session.')

"""Run four production clients on one disposable DSH Web profile and a loopback model."""
from pathlib import Path
import sys

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'packages/learn-anything/test/browser'))
from tutor_host import sign_in, web_profile


def tutor_request(page, url, method, **args):
    reply = page.request.post(url.split('/?')[0] + '/api/learn-anything/' + method, data={
        'sessionId': 'tutor-flow', **args,
    }).json()
    assert reply['ok'], reply.get('error', {}).get('code')
    return reply['value']


def change_concepts(page, url, concepts):
    course = tutor_request(page, url, 'map/read')
    chapter = course['view']['chapters'][0]
    return tutor_request(page, url, 'map/save', expected=course['revision'], patch={
        'chapters': [{'id': chapter['id'], 'title': chapter['title'], 'kps': concepts}],
    })


def check_prior_step(panel, title):
    def edit_goal(goal):
        panel.locator('[data-action="edit-map"]').click()
        panel.locator('textarea[name="goal"]').fill(goal)
        panel.locator('[data-action="save-map"]').click()
        expect(panel.locator('.la-goal')).to_contain_text(goal)

    title.fill('Review empty tables')
    day = panel.locator('[name="step-day"]')
    day.fill('2031-01-02')
    edit_goal('New course goal')
    expect(title).to_have_value('Review empty tables')
    expect(day).to_have_value('2031-01-02')
    expect(panel.locator('.la-handoff')).to_contain_text('SQL lab · Counting visitors')
    expect(panel.locator('.la-handoff [role="alert"]')).to_contain_text('Try the empty table')
    expect(panel.locator('[data-action="createTask"]')).to_have_text('按原步骤新建待办')
    edit_goal('SQL lab')
    expect(panel.locator('.la-handoff [role="alert"]')).to_have_count(0)
    expect(title).to_have_value('Review empty tables')
    expect(day).to_have_value('2031-01-02')


def check_historical_card(page, url, panel, composer):
    # Remove exactly the concept named by the chat event. A different
    # concept still exists and must not become the historical card's target.
    change_concepts(page, url, [{'id': 'empty', 'title': 'Empty tables'}])
    panel.locator('[data-action="refresh"]').click()
    expect(panel.locator('[data-kp="count"]')).to_have_count(0)
    page.locator('[data-action="preview-record"]').first.click()
    expect(panel.locator('[data-record="detached"]')).to_be_visible()
    expect(panel.locator('.la-notes h2')).to_have_text('Counting visitors')
    expect(panel.locator('[data-record="intuition"]')).to_have_text('Rows include guest orders.')
    expect(panel.locator('.la-note-link, [data-action="teach-apprentice"], [data-action="correct-record"]')).to_have_count(0)

    # Both points have the same display title. Retain their route positions
    # in the actual composer when a user asks to correct either record.
    change_concepts(page, url, [
        {'id': 'empty', 'title': 'Counting visitors'},
        {'id': 'count', 'title': 'Counting visitors', 'restore': True},
    ])
    panel.locator('[data-action="refresh"]').click()
    picker = panel.locator('.la-notes select')
    expect(picker).to_have_value('count')
    for kp_id, position in [('count', 2), ('empty', 1)]:
        picker.select_option(kp_id)
        expect(panel.locator('.la-notes h2')).to_contain_text(f'第 {position} 个知识点')
        composer.fill('Draft to keep')
        panel.locator('[data-action="correct-record"]').click()
        expect(composer).to_contain_text('Draft to keep')
        expect(composer).to_contain_text(f'第 {position} 个知识点')
    composer.fill('')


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
    expect(page.locator('.la-topics-panel [data-topic-status="review"]').filter(has_text='SQL')).to_contain_text('今天有 1 个待复习')
    click('待办')
    field = page.get_by_role('textbox', name='快速添加任务')
    field.fill('DSH smoke task')
    field.press('Enter')
    task = page.locator('.planner-task-title').filter(has_text='DSH smoke task')
    expect(task).to_be_visible()
    click('日历')
    expect(page.locator('.fc')).to_be_visible()
    click('笔记')
    expect(page.locator('iframe').content_frame.locator('#sidebar')).to_be_visible(timeout=15000)
    click('待办')
    page.locator('button[data-view="today"]').click()
    expect(task).to_be_visible()

    # Only the bound Main Session can resume from a learning summary.
    click('SuperAgent')
    sa_panel = page.locator('.corilo-sa')
    expect(sa_panel.get_by_role('button', name='打开主对话', exact=True)).to_be_visible()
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
    click('打开主对话')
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
    expect(page.locator('.la-chip')).to_contain_text('今天有 1 个待复习')
    panel = page.locator('[data-sidebar-right-session="tutor-flow"] .la-learning')
    expect(panel.locator('.la-map')).to_be_visible(timeout=15000)
    expect(panel.locator('.la-resume')).to_contain_text('Two visitors and three orders')
    expect(panel.locator('.la-progress')).to_have_text('已掌握 0/2')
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
    check_prior_step(panel, title)
    assert not writes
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
    assert '早期的学习记录' not in preview and '练习足迹' not in preview and 'not saved' not in preview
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
    expect(panel.locator('.la-handoff [role="alert"]')).to_contain_text('记录或关联刚有更新')
    assert not target.exists()
    page.unroute('**/api/learn-anything/note/read', stale_record)
    filename.press('Escape')
    copy.click()
    expect(filename).to_be_focused()
    # Source edits leave the notebook revision unchanged. Verify all exported
    # text, keep a user-entered filename, and require a second confirmation.
    filename.fill('Custom name.md')
    change_concepts(page, url, [
        {'id': 'count', 'title': 'Counting visitors', 'sources': ['https://example.org/reference']},
        {'id': 'empty', 'title': 'Empty tables'},
    ])
    submit.click()
    expect(panel.locator('.la-handoff [role="alert"]')).to_contain_text('导出的内容有变化')
    expect(filename).to_have_value('Custom name.md')
    assert not (target.parent / 'Custom name.md').exists()
    assert not tutor_request(page, url, 'note/read', kpId='count').get('link')
    preview = panel.locator('.la-handoff pre').inner_text()
    assert 'reference' in preview and 'Rows include guest orders.' in preview
    filename.fill(target.name)
    target.write_text('existing content')
    submit.click()
    expect(panel.locator('.la-handoff [role="alert"]')).to_contain_text('已经有同名笔记')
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
    expect(panel.locator('.la-handoff-result')).to_contain_text('还没收到保存确认')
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
    expect(panel.locator('.la-handoff-result')).to_contain_text('还没收到保存确认')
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
    # Batch export is opt-in, keeps source and target intact on cancel, and
    # ignores the linked record on subsequent passes.
    def record_request(method, **args):
        return tutor_request(page, url, 'note/' + method, kpId='empty', **args)
    before = record_request('read')
    record_request('save', expected=before['revision'], intuition='Test an empty table.')
    batch_name = '学习 · Empty tables.md'
    batch_file = base / 'notes' / batch_name
    def batch(action):
        return panel.locator(f'[data-action="batch-{action}"]')
    batch('preview').click()
    expect(panel.locator('[data-batch-status="linked"]')).to_have_count(1)
    row = panel.locator('[data-batch-status="ready"]')
    row.locator('summary').click()
    expect(row.locator('pre')).to_contain_text('Test an empty table.')
    batch('close').click()
    assert not batch_file.exists() and not record_request('read').get('link')
    batch('preview').click()
    batch('confirm').click()
    expect(panel.locator('[data-batch-status="saved"]')).to_have_count(1)
    assert record_request('read')['link']['path'] == batch_name
    assert record_request('read')['view']['intuition'] == 'Test an empty table.'
    assert 'Test an empty table.' in batch_file.read_text()
    assert recovered.read_text() == 'User edit after the lost response'
    with page.expect_download() as report:
        batch('report').click()
    assert 'Test an empty table.' not in report.value.path().read_text()
    batch('close').click()
    batch('preview').click()
    expect(panel.locator('[data-batch-status="linked"]')).to_have_count(2)
    expect(batch('confirm')).to_have_count(0)
    batch('close').click()
    opened.click()
    expect(page.locator('iframe').content_frame.locator('#sidebar')).to_contain_text('Visitor study')
    click('SuperAgent')
    click('打开主对话')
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
    expect(panel.locator('.la-handoff')).to_contain_text('先不排期')
    panel.locator('[name="step-title"]').fill('Inbox lesson')

    def lose_receipt(route):
        committed = route.fetch().json()
        assert committed['ok'] and committed['value']['startAt'] is None
        route.fulfill(json={'ok': False, 'error': {'code': 'schedule/503'}})

    page.route('**/api/corilo-todos/v2/tasks/create', lose_receipt)
    panel.locator('[data-action="createTask"]').click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('还没收到保存确认')
    expect(panel.locator('[data-action="createTask"]')).to_have_count(0)
    page.unroute('**/api/corilo-todos/v2/tasks/create', lose_receipt)
    panel.locator('[data-action="recover-draft"]').click()
    expect(title).to_have_value('Inbox lesson')
    expect(panel.locator('[name="step-day"]')).to_have_value('')
    panel.locator('[data-action="createTask"]').click()
    expect(panel.locator('.la-handoff-result')).to_contain_text('已放进收集箱')
    assert writes[1].post_data_json['requestId'] == writes[2].post_data_json['requestId']
    # /note opens a real preview. The Tutor action only appends to the current
    # draft, without replacing it or sending the note to a model.
    composer = page.locator('[contenteditable="true"]:visible').first
    composer.fill('/note')
    composer.press('Enter')
    search = page.get_by_placeholder('搜索最近笔记…')
    expect(search).to_be_visible()
    search.fill('Empty tables')
    expect(page.get_by_text(batch_name, exact=True).first).to_be_visible()
    search.press('Enter')
    expect(search).to_have_count(0)
    study = page.locator('.corilo-notes-preview-study')
    expect(study).to_be_visible()
    composer.fill('Draft to keep')
    study.click()
    expect(composer).to_contain_text('Draft to keep')
    expect(composer).to_contain_text('Test an empty table.')
    composer.fill('')
    page.locator('[role="tab"]').filter(has_text='学习').first.click()
    panel.locator('[data-action="open-destination"]').click()
    page.locator('button[data-view="inbox"]').click()
    expect(page.locator('.planner-task-title').filter(has_text='Inbox lesson')).to_have_count(1)
    assert len(writes) == 3
    click('SuperAgent')
    click('打开主对话')
    card.get_by_role('button', name='进入学习', exact=True).click()
    panel.locator('[data-view="map"]').click()
    expect(panel.locator('[data-kp="count"]')).to_be_visible()
    check_historical_card(page, url, panel, composer)
    assert not errors, errors


if __name__ == '__main__':
    with web_profile(all_plugins=True) as profile:
        check_panels(*profile)
    print('DSH Web passed for Planner quick add, calendar, Notes, SuperAgent and resuming a tutor session.')

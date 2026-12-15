"""Real DSH Web authentication, learning tools, React client and persistence."""
from contextlib import closing
from http.client import HTTPConnection
import json
import re
import sqlite3
from urllib.parse import urlsplit

from playwright.sync_api import expect

from tutor_host import open_learning, sign_in, web_profile

TUTOR = 'tutor-flow'
API = '/api/learn-anything/'


def read_document(base, key):
    database = base / 'ws/.learn/learner.sqlite'
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
        return json.loads(db.execute('SELECT payload FROM documents WHERE key=?', (key,)).fetchone()[0])


def api_client(page, url):
    prefix = url.split('/?')[0] + API

    def post(action, status=200, *, sessionId=TUTOR, **args):
        payload = json.dumps(dict(args, sessionId=sessionId), ensure_ascii=False).encode('utf8')
        response = page.request.post(prefix + action, data=payload, headers={'content-type': 'application/json'})
        assert response.status == status, (action, response.status, response.text()[:500])
        assert 'no-store' in response.headers['cache-control']
        body = response.json()
        assert body['ok'] == (status == 200)
        return body['value'] if status == 200 else body['error']

    return post


def check_access(page, url, base, post):
    prefix = url.split('/?')[0] + API
    for action in ['map/read', 'map/save', 'note/read', 'note/save', 'note/export', 'status/read']:
        assert page.request.post(prefix + action, data={'sessionId': TUTOR}).status == 401
    sign_in(page, url)
    assert page.request.post(prefix + 'map/read', data={'sessionId': TUTOR},
                             headers={'origin': 'https://example.invalid'}).status == 403
    assert page.request.post(prefix + 'map/read', headers={'content-type': 'text/plain'}, data='plain text').status == 415
    malformed = page.request.post(prefix + 'map/read', headers={'content-type': 'application/json'}, data=b'{')
    assert malformed.status == 400 and malformed.json()['error']['code'] == 'INVALID_REQUEST'
    for session in ['ordinary', 'child']:
        for action in ['map/read', 'note/save', 'note/export']:
            assert post(action, 403, sessionId=session)['code'] == 'FORBIDDEN_SESSION'
    assert post('status/read', 404, sessionId='missing')['code'] == 'NOT_FOUND'
    assert post('map/read', 400, cwd='../legacy')['code'] == 'INVALID_REQUEST'
    assert post('note/read', 400, kpId='../count')['code'] == 'INVALID_REQUEST'
    rev = post('map/read')['revision']
    for field in ['resume', 'learner']:
        assert post('map/save', 400, expected=rev, patch={field: {}})['code'] == 'INVALID_REQUEST'
    resource = {'title': 'SQL', 'url': 'https://example.invalid/', 'note': '例' * 61000}
    too_large = post('map/save', 413, expected=rev, patch={'resources': [resource]})
    assert too_large['code'] == 'MAP_LIMIT_EXCEEDED' and too_large['maxBytes'] == 180000
    assert post('map/save', 413, expected=rev, patch={'goal': 'x' * 256000})['code'] == 'PAYLOAD_TOO_LARGE'
    # APIRequestContext always declares the length. Exercise the streaming
    # boundary with an actual chunked upload to the same disposable host.
    origin = urlsplit(prefix)
    cookies = '; '.join(c['name'] + '=' + c['value'] for c in page.context.cookies(prefix))
    with closing(HTTPConnection(origin.hostname, origin.port, timeout=10)) as client:
        body = iter([b'{' + b' ' * 128000, b' ' * 128000 + b'}'])
        client.request('POST', API + 'map/save', body=body, encode_chunked=True,
                       headers={'Content-Type': 'application/json', 'Cookie': cookies})
        received = client.getresponse()
        assert received.status == 413 and json.load(received)['error']['code'] == 'PAYLOAD_TOO_LARGE'
    assert post('map/read')['revision'] == rev

    # Check all access paths against an unmigrated workspace without touching its files.
    root = base / 'legacy/.learn'
    def contents():
        return {p.relative_to(root): p.read_bytes() for p in root.rglob('*') if p.is_file()}
    original = contents()
    for action, fields in [('map/read', {}), ('note/read', {'kpId': 'count'}),
                           ('note/save', {'kpId': 'count', 'expected': 'old', 'intuition': 'blocked'}),
                           ('note/export', {'kpId': 'count'})]:
        error = post(action, 409, sessionId='json-flow', **fields)
        assert error['code'] == 'MIGRATION_REQUIRED', error
    assert contents() == original
    assert not (base / 'legacy/.learn/learner.sqlite').exists()
    assert post('note/read', kpId='count')['view']['intuition'] == 'Rows include guest orders.'
    print('Authenticated tutor routes, session isolation, traversal rejection and unmigrated JSON protection passed.')


def check_visuals(page):
    simulation = page.locator('.la-simulate')
    expect(simulation).to_contain_text('3 rows remain')
    rows = page.locator('.la-row')
    expect(rows).to_have_count(8)
    expect(rows.nth(1)).to_have_text('活笔记 · 已记入「Counting visitors」')
    expect(rows.nth(2)).to_have_text('学习记录 · 已保存「Counting visitors」')
    simulation.get_by_role('switch').click()
    simulation.locator('[data-action="step"]').click()
    expect(simulation.locator('mark')).to_have_text('1 row remains')
    simulation.locator('[data-action="reset"]').click()
    expect(simulation.get_by_role('switch')).not_to_be_checked()
    expect(simulation.locator('.la-result')).to_contain_text('3 rows remain')

    for count in [2, 3, 4]:
        card = page.locator('.la-compare').filter(has_text=f'Compare {count} aggregates')
        expect(card.locator('thead th')).to_have_count(count + 1)
        expect(card.locator('code')).to_have_count(count)
        expect(card.locator('tbody tr').last.locator('td')).to_have_count(count)
        card.locator('summary').click()
        expect(card.locator('details p')).to_have_text('Check which values the aggregate receives.')
    concepts = page.locator('.la-compare').filter(has_text='Orders and guest orders')
    expect(concepts.locator('.la-relation circle')).to_have_count(2)
    concepts.locator('summary').click()
    expect(concepts.locator('.la-example').last).to_contain_text('This order has an account.')
    print('Simulate, reset, concept comparison and two-, three- and four-column comparisons passed.')


def click_save(page, panel, kind, status=200):
    with page.expect_response(lambda r: r.url.endswith(API + kind + '/save')) as received:
        panel.locator(f'[data-action="save-{kind}"]').click()
    response = received.value
    assert response.status == status, (response.status, response.text()[:500])
    if status == 409:
        error = response.json()['error']
        assert error['code'] == 'REVISION_CONFLICT' and 'revision' in error['latest']
        expect(panel.locator('[role="alert"]')).to_contain_text('草稿')
        expect(panel.locator(f'[data-action="save-{kind}"]')).to_be_disabled()
    elif status == 200:
        expect(panel.locator('.la-saved')).to_be_visible()
    return response


def reopen_draft(page, panel):
    # Closing a DSH pane actually unmounts it, even with keepMounted.
    page.locator(f'[data-sidebar-right-session="{TUTOR}"] button[aria-label="关闭"]').first.click()
    expect(panel).to_have_count(0)
    assert page.evaluate("!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))")
    expand = page.locator('[data-sidebar-right-expand]:visible')
    if expand.count():
        expand.click()
    with page.expect_response(lambda r: r.url.endswith(API + 'map/read')) as loaded:
        page.locator('[data-sidebar-right-guide-entry="corilo-learn"]').click()
    assert loaded.value.status == 200
    expect(panel.locator('.la-map')).to_be_visible()


def check_map(page, panel, post, base):
    expect(panel.locator('[data-action="to-todos"]')).to_have_count(0)
    resume = panel.locator('.la-resume')
    for text in ['接着上次学', 'Counted the rows', 'Try the empty table', 'playground/orders.sql']:
        expect(resume).to_contain_text(text)
    expect(resume.get_by_text('Which rows have an ID?', exact=True)).to_have_count(0)
    expect(resume.get_by_role('heading')).to_have_text('Try the empty table')
    expect(resume.locator('[data-action="resume"]')).to_have_text('继续学习')
    expect(panel.locator('.la-progress')).to_have_text('已证实 0/2')
    expect(panel.locator('[data-kp="count"]')).to_have_attribute('aria-current', 'step')
    expect(panel.locator('.la-node', has=page.locator('[data-kp="count"]'))
           .locator('[data-action="review"]')).to_contain_text('待复习')
    expect(panel.locator('.la-project')).to_be_hidden()
    goal = panel.locator('.la-goal > summary')
    goal.press('Enter')
    expect(panel.locator('.la-project')).to_be_visible()
    expect(panel.locator('.la-project')).to_contain_text('Count every visit')
    goal.press('Space')
    expect(panel.locator('.la-project')).to_be_hidden()
    # A manual skip and restore both change the dock without a tool result.
    status = panel.locator('[data-status="count"]')
    expect(page.locator('.la-chip')).to_have_count(1)
    status.select_option('skipped')
    expect(resume).to_have_count(0)
    expect(panel.locator('.la-progress')).to_have_text('已证实 0/1')
    expect(page.locator('.la-chip')).to_have_count(0)
    status.select_option('exploring')
    expect(resume).to_contain_text('Two visitors and three orders')
    expect(page.locator('.la-chip')).to_have_count(1)
    resume.locator('.la-clue summary').click()
    expect(resume).to_contain_text('Which rows have an ID?')
    with page.expect_response(lambda r: r.url.endswith(API + 'map/save')) as saved:
        panel.locator('[data-status="count"]').select_option('fluent')
    assert saved.value.status == 200
    expect(panel.locator('.la-state').first).to_contain_text('自评')
    expect(panel.locator('[data-kp="empty"]')).to_have_attribute('aria-current', 'step')
    expect(panel.locator('.la-progress')).to_have_text('已证实 0/2')
    assert post('status/read')['mastered'] == 0
    record = read_document(base, 'kp/count')
    assert record['statusSource'] == 'learner' and not record['capability']['verified']
    assert record['evidence'][0]['level'] == 0 and record['evidence'][0]['assistance'] == 'demo'

    def edit_goal(goal):
        panel.locator('[data-action="edit-map"]').click()
        field = panel.locator('[name="goal"]')
        field.fill(goal)
        return field

    field = edit_goal('Guest analytics')
    reopen_draft(page, panel)
    expect(field).to_have_value('Guest analytics')
    assert read_document(base, 'course')['goal'] != 'Guest analytics'
    rev = post('map/read')['revision']
    note = post('note/read', kpId='count')
    post('note/save', kpId='count', expected=note['revision'], intuition='Other tab changed this note.')
    assert post('map/read')['revision'] == rev
    response = click_save(page, panel, 'map')
    assert response.request.post_data_json['patch'] == {'goal': 'Guest analytics'}
    assert read_document(base, 'course')['resume']['kpId'] == 'count'
    assert read_document(base, 'kp/count')['notebook']['intuition'] == 'Other tab changed this note.'

    field = edit_goal('Local map draft')
    # A second browser page shares the authenticated profile and DSH
    # session, but must see only the server value, never the first draft.
    with page.context.new_page() as sibling:
        sibling.goto(urlsplit(page.url)._replace(query='', fragment='').geturl())
        sibling.get_by_text('Visitor lab', exact=True).first.click()
        other = sibling.locator(f'[data-sidebar-right-session="{TUTOR}"] .la-learning')
        other.locator('[data-action="edit-map"]').click()
        expect(other.locator('[name="goal"]')).to_have_value('Guest analytics')
        other.locator('[name="goal"]').fill('Concurrent goal')
        newer = click_save(sibling, other, 'map').json()['value']
    conflict = click_save(page, panel, 'map', 409)
    assert conflict.json()['error']['latest']['revision'] == newer['revision']
    expect(field).to_have_value('Local map draft')
    assert read_document(base, 'course')['goal'] == 'Concurrent goal'
    reopen_draft(page, panel)
    expect(field).to_have_value('Local map draft')
    expect(panel.locator('[data-action="save-map"]')).to_be_disabled()
    with page.expect_download() as backup:
        panel.locator('[role="alert"]').get_by_role('button', name='下载草稿').click()
    assert json.loads(backup.value.path().read_text())['goal'] == 'Local map draft'
    panel.locator('[data-action="reload"]').click()
    expect(panel.locator('.la-map')).to_contain_text('Concurrent goal')
    print('Resume card, self-assessment, separate revisions and real map conflict with draft backup passed.')


def check_route_edits(page, panel, base):
    panel.locator('[data-action="edit-map"]').click()
    criterion = panel.get_by_label('达成标准', exact=True).first
    evidence = panel.get_by_label('实绩说明', exact=True).first
    met = panel.locator('.la-checkbox input').first
    task = panel.locator('.la-map-edit textarea').nth(1)
    met.check()
    evidence.fill('A learner demonstrated it.')
    for field in [criterion, task]:
        original = field.input_value()
        field.fill(original + ' changed')
        expect(met).not_to_be_checked()
        expect(met).to_be_disabled()
        expect(evidence).to_have_value('')
        expect(evidence).to_be_disabled()
        field.fill(original)
        expect(met).to_be_checked()
        expect(evidence).to_have_value('A learner demonstrated it.')
    met.uncheck()
    evidence.fill('')
    panel.get_by_role('button', name='添加章节').click()
    title = 'Joins ' + '连接' * 25 + 'LongWord' * 7
    panel.locator('[name="chapter"]').last.fill(title)
    panel.locator('[name="topic"]').last.fill('Count unmatched rows')
    panel.get_by_role('button', name='添加节点').last.click()
    panel.locator('[name="topic"]').last.fill('Join keys')
    row = panel.locator('.la-edit-kp').last
    row.get_by_role('button', name='上移').click()
    expect(row.locator('[name="topic"]')).to_have_value('Count unmatched rows')
    row.locator('summary').first.click()
    row.get_by_label('Join keys').check()
    # Each disclosure mounts its choices asynchronously. Wait for the
    # criterion group itself instead of clicking a prior prerequisite.
    criteria = row.locator('details').last
    criteria.locator('summary').click()
    criteria.locator('input').first.check()
    saved = click_save(page, panel, 'map').request.post_data_json['patch']
    assert set(saved) == {'chapters'}
    first, last = saved['chapters'][-1]['kps']
    assert first['title'] == 'Join keys' and last['prerequisites'] == [first['id']], saved
    assert last['servesCriteria'] == ['c1']
    expect(panel.locator('.la-chapter > summary').last).to_contain_text(title)
    chapter = panel.locator('.la-chapter > summary').first
    chapter.press('Space')
    expect(panel.locator('[data-kp="count"]')).to_be_hidden()
    node = panel.locator(f'[data-kp="{last["id"]}"]')
    node.press('Enter')
    expect(panel.locator('.la-notes h2')).to_have_text('Count unmatched rows')
    expect(panel.locator('.la-toolbar select')).to_be_focused()
    panel.locator('[data-action="back-map"]').press('Enter')
    expect(node).to_be_focused()
    expect(panel.locator('[data-kp="count"]')).to_be_hidden()
    chapter.press('Enter')
    expect(panel.locator('[data-kp="count"]')).to_be_visible()
    panel.locator('[data-action="edit-map"]').click()
    row.get_by_role('button', name='移除').click()
    click_save(page, panel, 'map')
    panel.locator('[data-view="notes"]').click()
    expect(panel.locator('.la-notes h2')).to_have_text('Counting visitors')
    assert read_document(base, 'kp/' + last['id'])['title'] == 'Count unmatched rows'
    panel.locator('[data-view="map"]').click()
    print('Chapter editing, ordering, prerequisites, criterion links and detached topic fallback passed.')


def check_notes(page, panel, post, base):
    expect(panel.locator('[data-action="to-notes"]')).to_have_count(0)
    panel.locator('[data-kp="count"]').click()
    intuition = panel.locator('textarea[name="intuition"]')
    expect(intuition).to_have_value('Other tab changed this note.')
    archive = panel.locator('.la-archive')
    expect(archive.locator('h3')).to_be_hidden()
    archive.locator('summary').click()
    expect(archive.locator('h3')).to_have_text('Visitor counts')
    expect(archive).to_contain_text('Legacy observation about missing IDs.')
    expect(archive).to_contain_text('NULL values')
    panel.locator('[data-action="add-entry"]').click()
    expect(panel.locator('textarea[name="entry"]').last).to_be_focused()
    panel.locator('select[name="kind"]').last.select_option('pitfall')
    panel.locator('textarea[name="entry"]').last.fill('A missing ID is still a row.')
    expect(panel.locator('[data-action="export"]')).to_be_disabled()
    response = click_save(page, panel, 'note')
    body = response.request.post_data_json
    assert 'intuition' not in body and 'entries' not in body
    assert body['upsertEntries'] == [{'kind': 'pitfall', 'text': 'A missing ID is still a row.'}]
    kp = read_document(base, 'kp/count')
    assert len(kp['notebook']['entries']) == 2 and kp['models'][0]['id'] == 'old'
    assert kp['facts'][0]['answer'] == 'NULL values'
    for action in ['export', 'export-course']:
        with page.expect_download() as download:
            panel.locator(f'[data-action="{action}"]').click()
        assert download.value.suggested_filename.endswith('.md')
        markdown = download.value.path().read_text()
        for text in ['Save this observation.', 'A missing ID is still a row.', 'Legacy observation', 'Tutor demonstrated']:
            assert text in markdown
        assert ('Empty tables' in markdown) == (action == 'export-course')

    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    panel.locator('[data-action="copy"]').click()
    expect(panel).to_contain_text('已复制 Markdown')
    assert 'A missing ID is still a row.' in page.evaluate('navigator.clipboard.readText()')
    panel.locator('[data-action="remove-entry"]').last.click()
    removed = click_save(page, panel, 'note').request.post_data_json
    assert removed['removeEntryIds'] == [kp['notebook']['entries'][-1]['id']]
    assert 'upsertEntries' not in removed
    intuition.fill('Never overwrite this draft')
    panel.locator('.la-toolbar select').select_option('empty')
    expect(intuition).to_have_value('')
    with page.expect_response(lambda r: r.url.endswith(API + 'note/read')):
        panel.locator('.la-toolbar select').select_option('count')
    expect(intuition).to_have_value('Never overwrite this draft')
    reopen_draft(page, panel)
    expect(panel.locator('[data-view="notes"]')).to_have_attribute('data-draft', 'true')
    expect(panel.locator('[data-kp="count"]')).to_have_attribute('aria-description', '有未保存的草稿')
    panel.locator('[data-kp="empty"]').click()
    expect(intuition).to_have_value('')
    panel.locator('.la-toolbar select').select_option('count')
    expect(intuition).to_have_value('Never overwrite this draft')
    latest = post('note/save', kpId='count', expected=post('note/read', kpId='count')['revision'],
                  intuition='Another tab saved a newer note.')
    conflict = click_save(page, panel, 'note', 409)
    assert conflict.json()['error']['latest'] == latest
    expect(intuition).to_have_value('Never overwrite this draft')
    assert read_document(base, 'kp/count')['notebook']['intuition'] == latest['view']['intuition']
    reopen_draft(page, panel)
    panel.locator('[data-kp="count"]').click()
    expect(intuition).to_have_value('Never overwrite this draft')
    expect(panel.locator('[data-action="save-note"]')).to_be_disabled()
    panel.locator('[data-action="reload"]').click()
    expect(intuition).to_have_value('Another tab saved a newer note.')

    # Seed a large saved notebook, then submit a small incremental UI patch.
    # This hits the cumulative 180000-byte cap, below the HTTP transport limit.
    data = post('note/read', kpId='empty')
    large = post('note/save', kpId='empty', expected=data['revision'],
                 upsertEntries=[{'text': '参' * 1500, 'kind': 'aha'} for _ in range(38)])
    panel.locator('.la-toolbar select').select_option('empty')
    expect(panel.locator('textarea[name="entry"]')).to_have_count(38)
    draft = '问' * 4000
    intuition.fill(draft)
    blocked = click_save(page, panel, 'note', 413)
    assert blocked.json()['error']['code'] == 'NOTE_LIMIT_EXCEEDED'
    assert len(blocked.request.post_data_buffer) < 13000
    expect(panel.locator('[role="alert"]')).to_contain_text('180 KB')
    expect(intuition).to_have_value(draft)
    assert post('note/read', kpId='empty')['revision'] == large['revision']
    intuition.fill('Try with zero orders.')
    click_save(page, panel, 'note')
    assert len(read_document(base, 'kp/empty')['notebook']['entries']) == 38
    print('Incremental notes, archive, Markdown downloads, 409 and the 180 KB notebook limit passed.')


def check_chip_and_locale(page, panel, base, post):
    chip = page.locator('.la-chip')
    expect(chip).to_have_text('今日保鲜 1 项')
    editor = page.locator('[contenteditable="true"]:visible').first
    expect(chip).to_be_enabled()
    editor.fill('Do not submit my draft.')
    expect(chip).to_be_disabled()
    panel.locator('[data-view="map"]').click()
    resume = panel.locator('[data-action="resume"]')
    expect(resume).to_be_disabled()
    expect(panel.locator('[data-action="review"]')).to_be_disabled()
    expect(panel.locator('.la-shortcut-hint')).to_contain_text('草稿或附件')
    expect(editor).to_contain_text('Do not submit my draft.')
    # Exercise the host editor's keyboard deletion path after focus moved to the map.
    editor.press('ControlOrMeta+a')
    editor.press('Backspace')
    expect(editor).to_have_text('')
    expect(chip).to_be_enabled()
    expect(resume).to_be_enabled()
    expect(panel.locator('[data-action="review"]')).to_be_enabled()
    expect(panel.locator('.la-shortcut-hint')).to_have_count(0)
    chip.click()
    expect(page.get_by_text('Review started.', exact=True)).to_be_visible(timeout=20000)
    expect(page.get_by_text(re.compile('请用一个 30 秒的小情境')).last).to_be_visible()
    editor.fill('COUNT(*) counts every order.')
    editor.press('Enter')
    expect(page.get_by_text('Recall recorded.', exact=True)).to_be_visible(timeout=20000)
    expect(chip).to_have_count(0)
    assert post('status/read')['due'] == 0
    assert read_document(base, 'kp/count')['evidence'][-1]['recall'] == 'good'

    panel.locator('[data-view="notes"]').click()
    field = panel.locator('[name="intuition"]')
    field.fill('This draft survives a language switch.')
    page.get_by_role('button', name='账号菜单', exact=True).click()
    page.get_by_role('menuitem', name='设置', exact=True).click()
    page.get_by_role('button', name='中文', exact=True).click()
    page.get_by_role('menuitem', name='English', exact=True).click()
    page.get_by_role('button', name='Close', exact=True).last.click()
    expect(panel.locator('[data-view="notes"]')).to_have_text('Notes')
    expect(field).to_have_value('This draft survives a language switch.')
    click_save(page, panel, 'note')
    panel.get_by_role('button', name='Map', exact=True).click()
    expect(panel.locator('.la-resume')).to_contain_text('Pick up where you left off')
    resume.click()
    expect(page.get_by_text('Resuming the visitor example.', exact=True)).to_be_visible(timeout=20000)
    expect(page.get_by_text(re.compile('Please check where I left off on topic count')).last).to_be_visible()
    expect(page.get_by_text('I have already seen the clue from last time.', exact=False).last).to_be_visible()
    print('Composer draft safety, warm-up and resume prompts, due chip refresh and live locale change passed.')


def check_narrow_panel(panel):
    assert panel.evaluate('el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1')
    scroll = panel.locator('.la-scroll')
    assert scroll.evaluate('el => el.clientWidth > 0 && el.clientWidth <= 320 && el.scrollWidth <= el.clientWidth + 1')
    small = panel.locator('button:visible, select:visible, summary:visible').evaluate_all("""
        items => items.filter(el => el.offsetWidth < 44 || el.offsetHeight < 44)
                      .map(el => [el.outerHTML.slice(0, 100), el.offsetWidth, el.offsetHeight])
    """)
    assert not small, small


def run():
    with web_profile() as (page, url, base):
        post = api_client(page, url)
        check_access(page, url, base, post)
        # Default standard-preset sessions must not show the Learning entry in the right sidebar guide.
        page.locator('[data-sidebar-right-expand]:visible').click()
        expect(page.locator('[data-sidebar-right-guide]:visible')).to_be_visible()
        expect(page.locator('[data-sidebar-right-guide-entry="corilo-learn"]')).to_have_count(0)
        with page.expect_response(lambda r: r.url.endswith(API + 'status/read')) as live:
            page.get_by_text('Visitor lab', exact=True).first.click()
        assert live.value.json()['value']['due'] == 1
        expect(page.locator('.la-chip')).to_have_text('今日保鲜 1 项')
        check_visuals(page)
        panel = open_learning(page)
        check_map(page, panel, post, base)
        check_route_edits(page, panel, base)
        check_notes(page, panel, post, base)
        check_chip_and_locale(page, panel, base, post)
        page.set_viewport_size({'width': 390, 'height': 844})
        page.emulate_media(reduced_motion='reduce')
        expect(panel.locator('.la-resume')).to_be_visible()
        panel.evaluate('el => el.style.maxWidth = "320px"')
        assert panel.locator('[data-action="resume"]').evaluate(
            "el => getComputedStyle(el).transitionDuration.split(',').every(s => parseFloat(s) === 0)")
        check_narrow_panel(panel)
        panel.locator('[data-kp="count"]').click()
        expect(panel.locator('.la-notes')).to_be_visible()
        expect(panel.locator('.la-notes h2')).to_have_text('Counting visitors')
        check_narrow_panel(panel)
        # Simulate an empty course after a replay. The previous session's
        # projection must not supply a stale progress counter or resume action.
        page.route('**' + API + 'map/read', lambda route: route.fulfill(json={'ok': True, 'value': None}))
        panel.locator('[data-action="refresh"]').click()
        expect(panel.locator('.la-notes.la-empty')).to_be_visible()
        panel.locator('.la-notes.la-empty button').click()
        expect(panel.locator('.la-map.la-empty')).to_contain_text('What would you like to solve?')
        expect(panel.locator('.la-progress, .la-resume, [data-action="review"]')).to_have_count(0)
        print('320px layout, touch controls, reduced motion and empty-course fallback passed.')
    print('DSH Web tutor checks passed in Chromium with a loopback model.')


if __name__ == '__main__':
    run()

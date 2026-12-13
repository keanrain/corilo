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
    click('打开主 Session')
    card = page.locator('.corilo-sa-chat-row').filter(has_text='SQL lab')
    expect(card).to_contain_text('已掌握 0/2')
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
    panel.locator('[data-kp="count"]').click()
    expect(panel.locator('[name="intuition"]')).to_have_value('Rows include guest orders.')
    click('Superagent')
    click('打开主 Session')
    expect(card).to_be_visible()
    assert not errors, errors


if __name__ == '__main__':
    with web_profile(all_plugins=True) as profile:
        check_panels(*profile)
    print('DSH Web passed for Planner quick add, calendar, Notes, SuperAgent and resuming a tutor session.')

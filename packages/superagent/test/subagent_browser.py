"""Check the first native Worker request and its right sidebar in DSH Web."""
import json
from pathlib import Path
import sys
import time

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'packages/learn-anything/test/browser'))
from tutor_host import sign_in, web_profile


def check(page, url, base):
    sign_in(page, url)
    origin = url.split('/?')[0]

    # 1. SuperAgent Main chat (preset superagent-coordinator) must not show the Learning guide entry.
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    page.get_by_role('button', name='打开主对话', exact=True).click()
    page.locator('[data-sidebar-right-expand]:visible').click()
    expect(page.locator('[data-sidebar-right-guide]:visible')).to_be_visible()
    expect(page.locator('[data-sidebar-right-guide-entry="corilo-learn"]')).to_have_count(0)

    # 2. Dispatch a real SuperAgent researcher task and wait for its native subagent session.
    title = '侧面板子对话验证'
    res = page.request.post(
        origin + '/api/corilo-superagent/tasks/dispatch',
        headers={'content-type': 'application/json'},
        data={'title': title, 'brief': '验证子代理不进入未分组并可在右侧面板打开。', 'role': 'researcher'},
    )
    assert res.status == 200 and res.json()['ok'], res.text()
    task_id = res.json()['value']['id']

    task = None
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        ov = page.request.post(
            origin + '/api/corilo-superagent/overview',
            headers={'content-type': 'application/json'},
            data={'status': 'all', 'limit': 20},
        ).json()
        assert ov['ok'], ov
        found = next((item for item in ov['value']['tasks'] if item['id'] == task_id), None)
        if found and found.get('workerSessionId'):
            task = found
            break
        time.sleep(0.2)

    assert task is not None, 'Worker subagent did not launch within timeout'
    assert task['workerParentSessionId'] == 'bound-main', task
    assert task['cwd'] == str(base / 'coordinator')
    assert not (base / 'assistant' / 'tasks' / task_id).exists()
    worker_id = task['workerSessionId']

    # 3. Ordinary left sidebar must omit the subagent worker (never placed under Ungrouped / 未分组).
    expect(page.get_by_text(f'[Research] {title}', exact=False)).to_have_count(0)

    # 4. Clicking "打开执行对话" from the SuperAgent panel switches to Main chat and opens the worker in the right sidebar.
    page.get_by_role('button', name='SuperAgent', exact=True).click()
    panel = page.locator('.corilo-sa')
    row = panel.locator('.corilo-sa-row, .corilo-sa-inbox-card').filter(has_text=title)
    expect(row).to_be_visible()
    row.get_by_role('button', name='打开执行对话', exact=True).click()

    right_panel = page.locator('[data-sidebar-right-session="bound-main"][data-sidebar-right-open]')
    expect(right_panel).to_be_visible(timeout=15000)
    # The right sidebar renders the subagent conversation (containing the task prompt or title).
    expect(right_panel).to_contain_text(title, timeout=15000)
    # Main chat remains active in the main area, and the worker never appears outside the right sidebar.
    expect(page.locator('.corilo-sa-chat-row').filter(has_text='SQL lab')).to_be_visible()
    outside_matches = page.evaluate(
        """needle => {
          const right = document.querySelector('[data-sidebar-right-panel]');
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const hits = [];
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (right && right.contains(node)) continue;
            if ((node.textContent || '').includes(needle)) hits.push(node.textContent.trim());
          }
          return hits;
        }""",
        f'[Research] {title}',
    )
    assert not outside_matches, f'Unexpected worker entry outside right sidebar: {outside_matches}'

    # A visible sidebar alone does not mean that the child reached its model.
    # Inspect the first request, before a later nudge could mask missing tools.
    def first_worker_request():
        for path in sorted((base / 'requests').glob('req-*.json')):
            request = json.loads(path.read_text(encoding='utf-8'))
            system = json.dumps(request.get('system'), ensure_ascii=False)
            if 'Superagent Worker Assignment' in system and task_id in system:
                return request

    deadline = time.monotonic() + 10
    while not (request := first_worker_request()) and time.monotonic() < deadline:
        time.sleep(0.1)
    assert request, 'Researcher did not issue a model request with the assigned task'
    names = {tool['name'] for tool in request['tools']}
    assert {'superagent_report', 'read', 'web_search'} <= names, names
    assert not names.intersection({'superagent_dispatch', 'write', 'edit', 'bash', 'pwsh'}), names
    print(f'SuperAgent subagent worker {worker_id} verified in DSH Web right sidebar without ungrouped sidebar clutter.')


if __name__ == '__main__':
    with web_profile(all_plugins=True) as args:
        check(*args)
    print('SuperAgent native subagent + right-sidebar browser check passed.')

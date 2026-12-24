"""Run a real DSH Web with a disposable instance and a synthetic task library."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def planner_page(*, english=False, missing_identity=False, touch=False):
    with tempfile.TemporaryDirectory(prefix='corilo-planner-') as tmp:
        base = Path(tmp)
        patch = base / 'patch.yml'
        example = (ROOT / 'todos.patch.example.yml').read_text()
        example = example.replace('/absolute/corilo-install/node_modules/@corilo/dsh-todos', str(ROOT))
        example += f'- id: workspace-controller\n  config:\n    documentsDirectory: {base}/workspace\n'
        patch.write_text(example.replace('/absolute/corilo-instance', tmp))
        log = base / 'host.log'
        env = dict(os.environ, HOME=tmp, DSH_HOME=str(base/'home'),
                   DSH_AGENTS_HOME=str(base/'agents'), XDG_CONFIG_HOME=str(base/'config'))
        with log.open('w') as output:
            host = subprocess.Popen(
                ['node', str(ROOT/'node_modules/@deepseek-ai/dsh/lib/bin.js'), 'web',
                 '--patch', str(patch), '--no-open', '--port', '0'],
                cwd=base, env=env, stdout=output, stderr=output)
            try:
                for _ in range(600):
                    assert host.poll() is None, 'DSH exited before reporting its address'
                    match = re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)', log.read_text())
                    if match:
                        break
                    time.sleep(.1)
                assert match, 'DSH startup timed out'
                with sync_playwright() as driver:
                    browser = driver.chromium.launch(headless=True, executable_path=shutil.which('chromium'))
                    page = browser.new_page(locale='en-US' if english else 'zh-CN', has_touch=touch,
                                            viewport={'width': 1480, 'height': 940})
                    errors, requests = [], []
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    page.on('request', lambda req: requests.append(req.url.split('/api/corilo-todos/')[-1])
                            if '/api/corilo-todos/' in req.url else None)
                    if missing_identity:
                        page.route('**/api/corilo-todos/v2/identity', lambda route: route.fulfill(status=404))
                    page.set_default_timeout(12000)
                    page.goto(match[1])
                    proceed, tasks = ('Continue', 'Todos') if english else ('继续', '待办')
                    welcome = page.get_by_role('button', name=proceed, exact=True)
                    dismiss = page.get_by_role('button', name=re.compile('^(Close|关闭|Configure later|稍后配置)$'))
                    welcome.or_(dismiss).first.wait_for()
                    if welcome.is_visible():
                        welcome.click()
                    try:
                        dismiss.wait_for(state='visible', timeout=1500)
                        dismiss.click()
                    except Exception:
                        pass
                    page.get_by_role('button', name=tasks, exact=True).click()
                    yield page
                    assert 'v2/identity' in requests
                    assert all(route.startswith('v2/') for route in requests), requests
                    assert not errors, errors
                    browser.close()
            finally:
                host.terminate()
                host.wait(timeout=20)

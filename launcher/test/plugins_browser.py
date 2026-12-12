"""Exercise the three DSH 0.3 clients in one disposable Web profile, without a model."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DSH = ['node', str(ROOT / 'plugins/notes/node_modules/@deepseek-ai/dsh/lib/bin.js')]


def check_panels(url):
    with sync_playwright() as driver:
        browser = driver.chromium.launch(headless=True, executable_path=shutil.which('chromium'))
        page = browser.new_page(locale='zh-CN', viewport={'width': 1480, 'height': 940})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        def click(name):
            page.get_by_role('button', name=name, exact=True).click()

        page.goto(url)
        click('继续')
        click('关闭')
        click('待办')
        field = page.get_by_role('textbox', name='快速添加任务')
        field.fill('DSH smoke task')
        field.press('Enter')
        task = page.get_by_text('DSH smoke task', exact=True)
        expect(task).to_be_visible()
        click('日历')
        expect(page.locator('.fc')).to_be_visible()
        click('笔记')
        expect(page.locator('iframe').content_frame.locator('#sidebar')).to_be_visible()
        click('待办')
        page.locator('button[data-view="today"]').click()
        expect(task).to_be_visible()
        click('Superagent')
        expect(page.get_by_role('button', name='打开主 Session', exact=True)).to_be_visible()
        assert not errors, errors
        browser.close()


def run(base):
    env = dict(os.environ, HOME=str(base), DSH_HOME=str(base / 'dsh'),
               DSH_AGENTS_HOME=str(base / 'agents'), XDG_CONFIG_HOME=str(base / 'config'))
    for args in [
        ['--profile', 'check', '--from-default-profile', 'web', '--dump-config'],
        ['plugin', '--profile', 'check', 'add', str(ROOT / 'packages/superagent')],
    ]:
        subprocess.run(DSH + args, cwd=base, env=env, check=True, stdout=subprocess.DEVNULL)
    patch = base / 'patch.json'
    patch.write_text(json.dumps([{'insert': [
        {'id': 'corilo-notes', 'name': str(ROOT / 'plugins/notes/index.mjs'),
         'config': {'root': str(base / 'notes')}},
        {'id': 'corilo-todos', 'name': str(ROOT / 'plugins/todos/index.mjs'),
         'config': {'root': str(base / 'todos'), 'planner': True}},
    ]}, {'id': 'workspace-controller', 'config': {'documentsDirectory': str(base / 'workspace')}}]))
    log = base / 'host.log'
    with log.open('w') as out:
        host = subprocess.Popen(DSH + ['--profile', 'check', '--patch', str(patch), '--port', '0', '--no-open'],
                                env=env, cwd=base, stdout=out, stderr=out)
        try:
            for _ in range(600):
                assert host.poll() is None, 'DSH exited before Web startup'
                match = re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)', log.read_text())
                if match:
                    check_panels(match[1])
                    return
                time.sleep(.1)
            raise TimeoutError('DSH Web did not start')
        finally:
            if host.poll() is None:
                host.terminate()
                try:
                    host.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    host.kill()
                    host.wait()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='corilo-web-') as directory:
        run(Path(directory))
    print('DSH Web passed for Planner quick add, calendar, Notes and SuperAgent.')

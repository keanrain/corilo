"""Disposable real DSH for the tutor and combined plugin Playwright tests."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import time

from playwright.sync_api import Error, expect, sync_playwright


@contextmanager
def web_profile(all_plugins=False, *, host='host.mjs'):
    with tempfile.TemporaryDirectory(prefix='corilo-web-') as work:
        base = Path(work).resolve()
        script = Path(__file__).with_name(host).resolve()
        args = ['node', str(script), str(base)]
        if all_plugins:
            args.append('--all-plugins')
        log = base / 'host.log'
        with log.open('w') as out:
            process = subprocess.Popen(args, cwd=base, stdout=out, stderr=out, start_new_session=True)
            try:
                deadline = time.monotonic() + 120
                while not ((base / 'ready').exists() and (base / 'web.url').exists()):
                    if process.poll() is not None or time.monotonic() > deadline:
                        raise AssertionError('DSH startup failed\n' + log.read_text())
                    time.sleep(.1)
                url = (base / 'web.url').read_text()
                with sync_playwright() as driver:
                    browser = driver.chromium.launch(headless=True, executable_path=shutil.which('chromium'))
                    try:
                        context = browser.new_context(locale='zh-CN', viewport={'width': 1480, 'height': 1040})
                        page = context.new_page()
                        errors = []
                        page.on('pageerror', lambda error: errors.append(str(error)))
                        page.set_default_timeout(15000)
                        try:
                            yield page, url, base
                        except Error as error:
                            # A failed Playwright fetch includes cookies in its call log.
                            message = str(error).replace(url, '[DSH login URL]')
                            raise AssertionError(re.sub(r'(?i)cookie:.*', 'cookie: [redacted]', message)) from None
                        assert not errors, errors
                        assert process.poll() is None, log.read_text()
                    finally:
                        browser.close()
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()


def sign_in(page, url):
    page.goto(url)
    intro = page.get_by_role('button', name='继续', exact=True)
    intro.click()


def open_learning(page):
    page.locator('[data-sidebar-right-expand]:visible').click()
    entry = page.locator('[data-sidebar-right-guide-entry="corilo-learn"]')
    expect(entry).to_contain_text('学习')
    entry.click()
    panel = page.locator('[data-sidebar-right-session="tutor-flow"] .la-learning')
    expect(panel.locator('.la-map')).to_be_visible()
    expect(panel.locator('.la-resume')).to_contain_text('Two visitors and three orders')
    return panel

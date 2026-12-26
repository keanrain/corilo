"""Real Harness locale checks for owned notes UI; user text is never translated."""
import json, os, pathlib, re, shutil, subprocess, tempfile, time
from playwright.sync_api import sync_playwright, expect
ROOT = pathlib.Path(__file__).resolve().parents[1]


def check_native_actions(page, notes, original):
    composer = page.locator('[data-composer-input]:visible').first
    composer.fill('/note')
    composer.press('Enter')
    page.get_by_role('option').filter(has_text='Notes settings').click()
    settings = page.locator('[data-corilo-notes-settings]')
    expect(settings).to_be_visible()
    page.keyboard.press('Escape')
    expect(settings).to_be_hidden()

    composer.fill('@note:Language')
    page.get_by_text('Language.md', exact=True).click()
    chip = composer.locator('[data-composer-chip="corilo-note"]')
    expect(chip.locator('[data-slot="conversation.input.reference.icon"] svg')).to_be_visible()
    composer.press('ControlOrMeta+a')
    composer.press('Backspace')

    # A plain text file is a DSH file candidate, not a note candidate.
    composer.fill('@Source')
    page.get_by_text('Source.txt', exact=True).click()
    composer.locator('[data-composer-chip="reference"]').click()
    page.locator('.corilo-notes-doc-action').click()
    expect(page.get_by_text('Saved to Notes: Source.md')).to_be_visible()
    assert (notes / 'Source.md').read_text() == original
    page.locator('[data-textpreview-path]').click(button='right')
    page.get_by_role('menuitem', name='Save to Notes', exact=True).click()
    expect(page.get_by_text('Saved to Notes: Source (2).md')).to_be_visible()
    assert (notes / 'Source (2).md').read_text() == original


def run():
    with tempfile.TemporaryDirectory(prefix='corilo-notes-i18n-') as temp:
        base = pathlib.Path(temp)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, executable_path=shutil.which('chromium') or None)
            work = base
            notes = work / 'notes'
            notes.mkdir()
            original = '笔记 Notes — user content stays unchanged\n'
            (notes / 'Language.md').write_text(original)
            (notes / 'Source.txt').write_text(original)
            overlay = work / 'overlay.json'
            overlay.write_text(json.dumps([{'insert': [{'id': 'corilo-notes', 'name': str(ROOT / 'index.mjs'), 'config': {'root': str(notes)}}]}]))
            with (work / 'host.log').open('w') as log:
                host = subprocess.Popen(['node', str(ROOT / 'node_modules/@deepseek-ai/dsh/lib/bin.js'), 'web', '--patch', str(overlay), '--no-open', '--port', '0'], cwd=work, stdout=log, stderr=log, env=dict(os.environ, HOME=str(work / 'home'), DSH_HOME=str(work / 'harness'), DSH_AGENTS_HOME=str(work / 'agents'), XDG_CONFIG_HOME=str(work / 'config')))
                try:
                    url = None
                    for _ in range(400):
                        match = re.search(r'dsh web: (http://127\.0\.0\.1:\d+/\?[^\s\x1b]+)', (work / 'host.log').read_text())
                        if match:
                            url = match[1]
                            break
                        assert host.poll() is None, 'Harness failed before readiness'
                        time.sleep(.1)
                    assert url, 'Harness readiness timed out'
                    for locale in ['en-US', 'zh-CN']:
                        context = browser.new_context(locale=locale, viewport={'width': 1440, 'height': 1000})
                        page = context.new_page()
                        errors = []
                        page.on('pageerror', lambda error: errors.append(str(error)))
                        page.goto(url)
                        english = locale == 'en-US'
                        if english:
                            page.get_by_role('button', name=re.compile('^(Continue|继续)$')).click()
                        page.get_by_role('button', name=re.compile('^(Close|关闭|Configure later|稍后配置)$')).click()
                        notes_btn = page.get_by_role('button', name='Notes' if english else '笔记', exact=True)
                        notes_btn.wait_for()
                        if english:
                            check_native_actions(page, notes, original)
                        def switch_language():
                            page.get_by_role('button', name='Account menu' if english else '账号菜单', exact=True).click()
                            page.get_by_role('menuitem', name='Settings' if english else '设置', exact=True).click()
                            page.get_by_role('button', name='English' if english else '中文', exact=True).click()
                            page.get_by_role('menuitem', name='中文' if english else 'English', exact=True).click()
                            page.get_by_role('button', name='关闭' if english else 'Close', exact=True).last.click()

                        notes_btn.click()
                        iframe = page.locator('iframe')
                        expect(iframe).to_have_attribute('title', 'Corilo Notes library' if english else 'Corilo 笔记库')
                        frame = iframe.content_frame
                        expect(iframe).to_be_visible(timeout=20000)
                        expect(frame.locator('#corilo-workspace-alert')).to_be_hidden()
                        expect(frame.locator('#corilo-copy')).to_have_text('Save a copy' if english else '保存副本')
                        expect(frame.locator('#open-sidebar')).to_have_attribute('aria-label', 'Open file list' if english else '打开文件列表')
                        # Files.md interface strings follow the language too; note names never do.
                        expect(frame.locator('#new-file')).to_have_attribute('aria-label', 'New File (⌘N)' if english else '新建笔记（⌘N）')
                        expect(frame.locator('#new-file')).to_have_text('')
                        expect(frame.locator('#sidebar')).to_contain_text('Language')
                        # Change only the display language while the iframe holds unsaved text.
                        actual = page.frames[-1]
                        if not english:
                            defaults = []
                            def inspect_prompt(dialog):
                                defaults.append((dialog.message, dialog.default_value))
                                dialog.dismiss()
                            page.once('dialog', inspect_prompt)
                            actual.evaluate("() => prompt('Rename folder:', 'New Folder')")
                            assert defaults == [('重命名文件夹：', 'New Folder')], defaults
                        actual.evaluate("async()=>{await openFile('/Language.md');}")
                        actual.evaluate("()=>{clearInterval(window.saver);editor.replaceRange('保留草稿', {line:editor.lastLine(),ch:0});}")
                        before = actual.evaluate('()=>editor.getValue()')
                        switch_language()
                        expect(frame.locator('#corilo-copy')).to_have_text('保存副本' if english else 'Save a copy')
                        expect(frame.locator('#open-sidebar')).to_have_attribute('aria-label', '打开文件列表' if english else 'Open file list')
                        expect(frame.locator('#new-file')).to_have_attribute('aria-label', '新建笔记（⌘N）' if english else 'New File (⌘N)')
                        expect(frame.locator('#new-file')).to_have_text('')
                        assert actual.evaluate('()=>editor.getValue()') == before
                        actual.evaluate('async()=>{await syncCurrentFile();}')
                        assert not errors, errors
                        context.close()
                finally:
                    host.terminate()
                    try:
                        host.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        host.kill()
                        host.wait()
            browser.close()
    print('Notes passed /note settings, @note icon, document and file-menu copies, English and Chinese UI switching and draft preservation.')


if __name__ == '__main__':
    run()

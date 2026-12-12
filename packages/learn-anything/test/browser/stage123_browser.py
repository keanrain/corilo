"""Chromium Stage 1+2+3 component suite: cold-start settings, health check, help drawer, draft stash, freshness, timeline, export."""
import os, pathlib, shutil, socket, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[2]
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]

server = subprocess.Popen(['node', 'test/browser/smoke.mjs'], cwd=root, env=dict(os.environ, PORT=str(port)), stdout=subprocess.DEVNULL)
try:
    url = f'http://127.0.0.1:{port}/stage123'
    for _ in range(150):
        try:
            urllib.request.urlopen(url, timeout=1).close()
            break
        except OSError:
            time.sleep(.1)
    with sync_playwright() as p:
        options = {'headless': True}
        if shutil.which('chromium'):
            options['executable_path'] = shutil.which('chromium')
        browser = p.chromium.launch(**options)
        page = browser.new_page(viewport={'width': 960, 'height': 900})
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.goto(url)

        panel = page.locator('#learning-panel')
        menu = panel.locator('.la-stage-bar')
        def switch(label):
            menu.locator('summary').first.click()
            menu.get_by_role('button', name=label, exact=True).click()
            expect(menu).not_to_have_attribute('open', '')
        expect(menu.get_by_role('navigation')).to_be_hidden()
        menu.locator('summary').first.click()
        expect(menu.get_by_role('navigation')).to_be_visible()
        menu.locator('summary').first.press('Escape')
        expect(menu.get_by_role('navigation')).to_be_hidden()
        # 1. Cold-start settings access before any course/stats exist
        switch('设置')
        expect(panel.locator('.la-settings-key')).to_contain_text('DSH 决策服务可用')
        expect(panel.locator('.la-settings-adv')).to_have_count(0)
        panel.get_by_role('button', name='仅加速判题').click()
        expect(panel.get_by_label('启用决策模型加速')).to_be_checked()
        panel.get_by_text('加速范围与门槛',exact=True).click()
        expect(panel.get_by_label('高置信快速判题')).to_be_checked()
        expect(panel.get_by_label('检查我的理解')).not_to_be_checked()
        expect(panel.get_by_label('教材检索智能重排')).not_to_be_checked()
        panel.get_by_label('检查我的理解').check()
        panel.get_by_text('加速范围与门槛',exact=True).click()
        panel.get_by_label('隐藏练习卡的把握度选项').check()
        panel.get_by_role('button', name='保存设置').click()
        expect(panel.get_by_role('status')).to_contain_text('设置已保存')
        panel.get_by_role('button', name='测试连接').click()
        expect(panel.get_by_role('status')).to_contain_text('连接成功 · 120 ms')

        # 2. Route stage: memory freshness pill + 30s quick review prompt
        switch('路线')
        expect(panel.locator('.la-fresh[data-fresh="due"]')).to_have_text('待保鲜')
        expect(panel.locator('.la-fresh[data-fresh="fresh"]')).to_have_text('记忆稳定')
        stash = page.locator('#stash-exercise')
        reason = stash.get_by_role('textbox', name='写下你的判断')
        expect(stash.locator('.la-conf')).to_have_count(0)
        reason.fill('先进入等待队列')
        expect(stash.locator('.la-conf')).to_be_visible()
        reason.press('Control+Enter')
        expect(page.locator('#composer-draft')).to_have_text('暂存测试草稿')
        expect(stash.get_by_role('button', name='提交作答')).to_be_disabled()
        expect(panel.get_by_role('button', name='30秒快检')).to_be_disabled()
        stash.get_by_role('button', name='暂存草稿').click()
        expect(page.locator('#composer-draft')).to_have_text('')
        panel.get_by_role('button', name='30秒快检').click()
        expect(page.locator('#sent-prompts')).to_contain_text('30 秒新情境快检题')

        # 3. Understanding stage: evolution timeline + Markdown export + template + Decision health check + post-save CTA
        switch('我的理解')
        expect(panel.locator('.la-retry-summary')).to_contain_text('错题回看 · 待复查')
        panel.get_by_text('最近一次重试',exact=True).click()
        expect(panel.get_by_text('这一次 · 先入队等待',exact=True)).to_be_visible()
        panel.get_by_role('button',name='换题复查',exact=True).click()
        expect(page.locator('#sent-prompts')).to_contain_text('【复查请求】请核对 retryOf=v-original')
        expect(panel.locator('.la-retry-summary')).to_contain_text('当时的回答 · 直接扩容')
        evo = panel.locator('.la-evo')
        expect(evo).to_contain_text('理解演进（2 版）')
        evo.locator('summary').click()
        expect(evo).to_contain_text('初版：任务直接进线程执行。')
        panel.get_by_role('button', name='复制 Markdown 知识卡').click()
        expect(panel.locator('.la-target .la-inline-cta [role="status"]')).to_contain_text('Markdown')
        assert '# 线程池任务调度' in page.evaluate('window.__lastExport?.markdown || ""') or '# 线程池任务调度' in panel.locator('.la-export-box').inner_text()
        panel.get_by_role('button', name='编辑我的理解').click()
        # The first reply arrives after an edit, even though the UI cancelled it.
        page.evaluate('''() => {
            const real = window.fetch
            window.fetch = async (url, init) => {
              if (url.endsWith('/target/check')) {
                window.fetch = real
                window.firstSignal = init.signal
                await new Promise(resolve => { window.resumeCheck = resolve })
              }
              return real(url, init)
            }
        }''')
        panel.get_by_role('button', name='快速体检').click()
        panel.get_by_role('button', name='套用参考句式').click()
        assert page.evaluate('() => window.firstSignal.aborted')
        page.evaluate('() => window.resumeCheck()')
        expect(panel.locator('.la-health-pill')).to_have_count(0)
        panel.get_by_role('button', name='快速体检').click()
        expect(panel.locator('.la-health-pill[data-ok="true"]')).to_have_count(4)
        panel.get_by_role('button', name='保存笔记').click()
        panel.get_by_role('button', name='发给导师检验').click()
        expect(page.locator('#sent-prompts')).to_contain_text('我把自己的理解写好并保存了，请帮我看看。')

        # 4. Practice card separation & help drawer toggle
        prac = page.locator('#practice-exercise')
        expect(prac.locator('.la-practice-note')).to_be_visible()
        expect(prac.locator('.la-level')).to_have_count(0)
        expect(prac.locator('.la-conf')).to_have_count(0)
        first, second = prac.locator('.la-option').all()
        first.focus()
        first.press('Tab')
        expect(second).to_be_focused()
        expect(second).to_have_css('outline-style', 'solid')
        second.press('Shift+Tab')
        expect(first).to_be_focused()
        first.dispatch_event('keydown', {'key': 'b', 'isComposing': True})
        expect(second).to_have_attribute('aria-pressed', 'false')
        first.press('b')
        expect(second).to_have_attribute('aria-pressed', 'true')
        first.press('1')
        expect(first).to_have_attribute('aria-pressed', 'true')
        prac.get_by_role('button', name='卡住了？').click()
        expect(prac.locator('.la-help-group')).to_be_visible()
        expect(prac.get_by_role('button', name='直接讲', exact=True)).to_be_visible()
        expect(prac.locator('.la-help-actions')).to_be_visible()
        expect(prac.get_by_role('button', name='要个提示')).to_be_visible()
        expect(prac.get_by_text('太难了', exact=True)).to_be_hidden()
        prac.get_by_text('其他帮助与换题', exact=True).click()
        for action in ('这个词不懂', '不知道从哪开始', '太难了', '太简单', '歇一会儿'):
            expect(prac.get_by_role('button', name=action)).to_be_visible()
        prac.get_by_role('button', name='回到题目').click()
        expect(prac.locator('.la-help')).to_have_count(0)

        # 5. A single deliberate shortcut submits without confidence. Restore after delivery.
        expect(reason).to_have_value('先进入等待队列')
        expect(stash.locator('.la-quiz-foot .la-submit')).to_be_enabled()
        reason.press('End')
        reason.press('Enter')
        expect(reason).to_have_value('先进入等待队列\n')
        for guard in ('isComposing', 'repeat'):
            reason.dispatch_event('keydown', {'key': 'Enter', 'ctrlKey': True, guard: True})
        prompts = page.locator('#sent-prompts')
        expect(prompts).not_to_contain_text('【作答】')
        reason.press('Control+Enter')
        expect(stash.locator('.la-done')).to_have_text('已提交作答')
        expect(reason).to_be_hidden()
        stash.get_by_text('查看原题', exact=True).click()
        expect(reason).to_have_attribute('readonly', '')
        reason.press('Control+Enter')
        assert prompts.inner_text().count('【作答】') == 1
        expect(prompts).not_to_contain_text('把握：')
        stash.get_by_role('button', name='恢复原草稿').click()
        expect(page.locator('#composer-draft')).to_have_text('暂存测试草稿')

        # Exercise the built sidebar at real CSS viewport sizes with touch emulation.
        phone = browser.new_page(viewport={'width': 320, 'height': 640}, is_mobile=True, has_touch=True)
        phone.on('pageerror', lambda err: errors.append(str(err)))
        phone.goto(url + '?focus')
        card = phone.locator('.la-quiz')
        expect(card).to_be_visible()
        def fits():
            assert phone.evaluate('innerWidth') == phone.viewport_size['width']
            for scope in [phone.locator('.la-learning'), phone.locator('.la-learning > :last-child')]:
                assert scope.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        def go(label):
            phone.locator('.la-stage-bar > summary').tap()
            phone.locator('.la-stage-bar').get_by_role('button', name=label, exact=True).tap()
        fits()
        expect(card.locator('.la-conf')).to_be_hidden()
        expect(card.get_by_role('button', name='歇一会儿')).to_have_count(0)
        expect(phone.locator('.la-task-nav')).to_have_count(0)
        for button in card.get_by_role('button').all():
            assert button.bounding_box()['height'] >= 44
        card.locator('.la-option').first.tap()
        reason = card.get_by_role('textbox')
        expect(reason).to_have_css('font-size', '16px')
        answer = '等候区还有空位。\n顾客 → 排队等候'
        reason.fill(answer)
        card.get_by_role('button', name='稳', exact=True).tap()
        expect(card.locator('.la-submit')).to_be_enabled()
        phone.emulate_media(reduced_motion='reduce', color_scheme='dark')
        expect(card.locator('.la-option').first).to_have_css('transition-duration', '0s')
        expect(card.locator('.la-option').first).to_have_attribute('aria-pressed', 'true')
        for width in [280, 320, 390, 430, 768, 1100]:
            phone.set_viewport_size({'width': width, 'height': 700})
            fits()
            assert card.bounding_box()['width'] <= 704
            first, second = [option.bounding_box() for option in card.locator('.la-option').all()]
            if width <= 430:
                assert first['y'] + first['height'] <= second['y']
            else:
                assert first['x'] + first['width'] <= second['x'] and first['y'] == second['y']
        phone.set_viewport_size({'width': 320, 'height': 568})
        phone.locator('.la-learning').evaluate('el => {el.scrollTop = 0}')
        expect(card.locator('.la-submit')).to_be_in_viewport(ratio=1)
        for label, selector in [('设置', '.la-settings'), ('路线', '.la-outline'), ('我的理解', '.la-target'), ('练习', '.la-quiz')]:
            go(label)
            expect(phone.locator(selector)).to_be_visible()
            fits()
            if label == '路线':
                axis = phone.locator('.la-node').first.bounding_box()
                for dot in phone.locator('.la-stop-dot').all():
                    box = dot.bounding_box()
                    assert abs(box['x'] + box['width']/2 - axis['x'] - axis['width']/2) <= 1
        expect(reason).to_have_value(answer)
        expect(card.get_by_role('button', name='稳', exact=True)).to_have_attribute('aria-pressed', 'true')
        card.locator('.la-submit').tap()
        expect(phone.locator('.la-grading-wait')).to_be_visible()
        expect(card.locator('.la-done')).to_have_count(0)
        expect(card.locator('.la-pre dt')).to_have_count(2)
        assert card.locator('.la-pre dd').last.text_content() == answer
        expect(card.locator('.la-submit')).to_have_count(0)
        expect(reason).to_be_hidden()
        phone.close()
        assert not errors, f'Unexpected page errors: {errors}'
        browser.close()
    print('Stage 1+2+3 Chromium suite passed: cold-start settings, freshness, quick review, timeline, export, health check, help drawer, and draft stash.')
finally:
    server.terminate()
    server.wait(timeout=5)

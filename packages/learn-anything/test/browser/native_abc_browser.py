"""Verify Learn Anything Phases A, B, and C (F1-F6) in real DSH 0.4.0-alpha.1 + Chromium."""
import json
import os
import re
from pathlib import Path

from playwright.sync_api import expect

from tutor_host import check_contrast, sign_in, web_profile


SHOT_DIR = os.environ.get('LA_SCREENSHOT_DIR')


def shot(page, name):
    """Save an optional acceptance screenshot when LA_SCREENSHOT_DIR is set."""
    if SHOT_DIR:
        Path(SHOT_DIR).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(SHOT_DIR) / f'{name}.png'))


def switch_to_learning(page, tutor_id):
    sidebar = page.locator(f'[data-sidebar-right-panel][data-sidebar-right-session="{tutor_id}"]')
    panel = sidebar.locator('.la-learning')
    if panel.count() and panel.is_visible():
        return panel
    existing_tab = sidebar.get_by_role('tab', name=re.compile(r'^学习'))
    if existing_tab.count() and existing_tab.first.is_visible():
        existing_tab.first.click()
        expect(panel).to_be_visible(timeout=15000)
        return panel
    entry = page.locator('[data-sidebar-right-guide-entry="corilo-learn"]:visible')
    if entry.count():
        entry.first.click()
        expect(panel).to_be_visible(timeout=15000)
        return panel
    new_tab_btn = sidebar.get_by_role('button', name='新标签页')
    if new_tab_btn.count() and new_tab_btn.first.is_visible():
        new_tab_btn.first.click()
    else:
        expand = page.locator('[data-sidebar-right-expand]:visible')
        if expand.count():
            expand.first.click()
    expect(entry.first).to_be_visible(timeout=15000)
    entry.first.click()
    expect(panel).to_be_visible(timeout=15000)
    return panel


def check_abc(page, url, base):
    errors = []
    page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))

    def on_console(msg):
        if msg.type == 'error':
            errors.append(f'console.error: {msg.text}')

    page.on('console', on_console)

    meta = json.loads((base / 'abc-meta.json').read_text(encoding='utf-8'))
    sign_in(page, url)

    # Initial default standard session must stay completely isolated from F3/F6.
    expect(page.locator('[data-stage-goal]')).to_have_count(0)
    expect(page.get_by_role('button', name=re.compile(r'^会话面板\s+学习'))).to_have_count(0)

    # Open the seeded tutor session.
    page.get_by_text('SQL 进阶实验', exact=True).first.click()

    # F5: Driver verified real DSH spawn subagent preread & hallucination filtering.
    assert 'subagent (spawn)' in meta['prereadText']
    assert 'material_read' in meta['prereadText']

    # F6: StageGoalDock renders above composer showing Chapter 1 only; no dsh-goal bar.
    stage_dock = page.locator('[data-stage-goal]')
    expect(stage_dock).to_be_visible(timeout=15000)
    expect(stage_dock).to_contain_text('基础筛选')
    expect(stage_dock).to_contain_text('阶段 1/2')

    # F1 (chat source chip): renders title cleanly (never raw m-...#2) & opens reader.txt preview on click.
    chat_sources = page.locator('.la-chat-sources')
    expect(chat_sources).to_be_visible(timeout=15000)
    expect(chat_sources).to_contain_text('SQL 查询基础教程')
    assert meta['materialId'] not in chat_sources.inner_text()
    shot(page, 'f1_f6_chat_sources_stage_dock')

    source_chip = chat_sources.locator('button[data-source-ref]').first
    source_chip.click()
    sidebar = page.locator(f'[data-sidebar-right-panel][data-sidebar-right-session="{meta["tutorSessionId"]}"]')
    expect(sidebar).to_contain_text('WHERE 子句在分组和聚合之前逐行过滤记录', timeout=15000)
    shot(page, 'f1_reader_preview')

    # Open Learning tab to verify Map/Notes clickable source chips (F1) & Terminal launcher (F4).
    panel = switch_to_learning(page, meta['tutorSessionId'])
    panel.locator('.la-goal > summary').click()
    panel.get_by_text(re.compile(r'^参考资料')).click()
    map_source_btn = panel.locator(f'button[data-source-ref="{meta["sourceRef"]}"]').first
    expect(map_source_btn).to_be_visible()
    expect(map_source_btn).to_contain_text('SQL 查询基础教程')
    assert meta['materialId'] not in map_source_btn.inner_text()
    shot(page, 'f1_map_source')
    map_source_btn.click()
    expect(sidebar).to_contain_text('第 2 章 WHERE 条件筛选', timeout=15000)

    # Reopen Learning tab and verify Note source chip.
    panel = switch_to_learning(page, meta['tutorSessionId'])
    panel.locator('[data-kp="where"]').click()
    expect(panel.locator('.la-notes')).to_be_visible()
    note_source_btn = panel.locator(f'button[data-source-ref="{meta["sourceRef"]}"]').first
    expect(note_source_btn).to_be_visible()
    shot(page, 'f1_note_source')
    note_source_btn.click()
    expect(sidebar).to_contain_text('必须显式使用 IS NULL', timeout=15000)

    # F4: Terminal launcher button visible in Learning tab and opens DSH terminal pane.
    panel = switch_to_learning(page, meta['tutorSessionId'])
    open_term_btn = panel.locator('[data-action="open-terminal"]')
    expect(open_term_btn).to_be_visible()
    open_term_btn.click()
    expect(sidebar.get_by_role('tab', name=re.compile(r'^(bash|sh|zsh|终端|Terminal)', re.I)).first).to_be_visible(timeout=15000)
    expect(sidebar.get_by_role('textbox', name='终端')).to_be_visible(timeout=15000)
    shot(page, 'f4_terminal')

    # Switch back to Learning tab so Panel / composer state is tidy.
    panel = switch_to_learning(page, meta['tutorSessionId'])
    panel.get_by_role('button', name='路线', exact=True).click()
    expect(panel.locator('.la-map')).to_be_visible()

    # F2: learn_next action card renders custom option buttons (raw JSON fence hidden),
    # guards non-empty composer draft, then settles + dispatches when composer is empty.
    next_options = page.locator('[data-learn-next-option]')
    expect(next_options).to_have_count(2, timeout=15000)
    assert '"action":"learn_next"' not in page.locator('body').inner_text()
    shot(page, 'f2_card_open')

    # Verify text over rendered backgrounds and independent keyboard rings in both modes.
    for dark in [True, False]:
        page.evaluate("""dark => {
          for (const el of [document.documentElement, document.body])
            el.toggleAttribute('data-ds-dark-theme', dark)
        }""", dark)
        page.wait_for_timeout(260)
        ratio = check_contrast(page, '.la-next-btn, .la-next-dismiss, .la-stage-badge, .la-stage-progress, .la-stage-focus')
        print(f'Card and stage contrast (dark={dark}) {ratio:.2f}')
        if dark:
            shot(page, 'dark_mode_f1_f2_f6')
    next_options.first.focus()
    page.keyboard.press('Tab')
    expect(next_options.last).to_be_focused()
    assert next_options.last.evaluate("el => getComputedStyle(el).outlineStyle === 'solid'")

    editor = page.get_by_role('textbox', name=re.compile(r'发消息|Send', re.I))
    editor.fill('草稿不该被覆盖')
    # Wait until the host has propagated the composer revision to the tutor.
    resume_button = panel.locator('[data-action="resume"]')
    expect(panel.locator('.la-shortcut-hint')).to_contain_text('不会自动发送')
    next_options.first.click()
    expect(page.locator('.la-next-notice')).to_be_visible(timeout=5000)
    expect(editor).to_have_text('草稿不该被覆盖')
    shot(page, 'f2_card_draft_guard')
    expect(next_options).to_have_count(2)

    # Focus moved to the card. Exercise the host's keyboard deletion path
    # and check both the visible text and the published composer state.
    editor.press('ControlOrMeta+a')
    editor.press('Backspace')
    expect(editor).to_have_text('')
    expect(panel.locator('.la-shortcut-hint')).to_have_count(0)
    expect(resume_button).to_be_enabled()
    next_options.first.click()
    expect(page.locator('[data-learn-next-settled="chosen"]')).to_be_visible(timeout=15000)
    expect(next_options).to_have_count(0)
    expect(page.get_by_text('已按你的选择继续下一小步。', exact=True)).to_be_visible(timeout=20000)
    shot(page, 'f2_card_chosen')

    # F3: due reviews remain actionable in the panel without lighting the running indicator.
    toggle = page.get_by_role('button', name='会话面板', exact=True).first
    expect(toggle).to_be_visible(timeout=15000)
    expect(toggle).not_to_have_attribute('data-running', '')
    assert not re.search(r'\d', toggle.inner_text()), f'Uncounted island leaked digits: {toggle.inner_text()}'
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    toggle.click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')

    refresh_text = page.get_by_text('有待复习内容', exact=True)
    refresh_cta = page.get_by_role('button', name='复习', exact=True)
    expect(page.get_by_role('button', name='接着学', exact=True)).to_be_visible(timeout=10000)
    expect(refresh_text).to_be_visible()
    expect(refresh_text).to_have_text('有待复习内容')
    expect(refresh_cta).to_be_visible()
    shot(page, 'f3_island')

    refresh_parent_text = refresh_text.locator('xpath=..').inner_text()
    assert not re.search(r'\d', refresh_parent_text), f'Due count leaked: {refresh_parent_text}'
    assert 'WHERE 条件' not in refresh_parent_text, f'KP title leaked in refresh item: {refresh_parent_text}'

    body_text = page.locator('body').inner_text()
    assert 'SPOILER_OPEN_QUESTION_999' not in body_text, 'openQuestion leaked to Learning Island'
    refresh_cta.click()
    expect(page.get_by_text('开始 30 秒保鲜回访。', exact=True)).to_be_visible(timeout=20000)

    # M2: Learning record "教给学徒" sends the teach-back prompt; learn_apprentice runs two real DSH spawn children
    # and the chat card shows the apprentice attempt + gaps, never the tutor-only expert answer.
    panel = switch_to_learning(page, meta['tutorSessionId'])
    panel.locator('[data-kp="where"]').click()
    teach = panel.locator('[data-action="teach-apprentice"]')
    expect(teach).to_be_enabled(timeout=15000)
    teach.click()
    card = page.locator('.la-apprentice[data-mode="apprentice"]')
    expect(card).to_be_visible(timeout=30000)
    expect(card.locator('[data-kind="must"]')).to_contain_text('UNKNOWN')
    expect(card.locator('[data-kind="questions"]')).to_contain_text('老师没教我')
    expect(card.locator('li[data-suspect]')).to_have_count(1)
    expect(page.get_by_text('学徒卡在 <> 与 NULL 上，先看看它的疑问。', exact=True)).to_be_visible(timeout=20000)
    assert 'EXPERT_SECRET_ANSWER_777' not in page.locator('body').inner_text(), 'expert answer leaked to learner UI'
    shot(page, 'm2_apprentice_card')

    if SHOT_DIR:
        desktop = page.viewport_size
        page.set_viewport_size({'width': 390, 'height': 844})
        page.wait_for_timeout(400)
        shot(page, 'mobile_390_panel')
        # Close right sidebar overlay if open to inspect 390px chat + F6 StageGoalDock.
        collapse = page.locator('[data-sidebar-right-collapse]:visible')
        if collapse.count():
            collapse.first.click()
            page.wait_for_timeout(300)
        shot(page, 'mobile_390_chat')
        page.set_viewport_size(desktop)
        page.wait_for_timeout(200)

    # F6: StageGoalDock local hide button dismisses the bar without touching progress.
    page.locator('[data-action="hide-stage-goal"]').click()
    expect(page.locator('[data-stage-goal]')).to_have_count(0)

    # Scope isolation check after leaving tutor session via 新建会话 (standard preset):
    page.get_by_role('button', name='新建会话').first.click()
    expect(page.locator('[data-stage-goal]')).to_have_count(0)
    expect(page.get_by_role('button', name=re.compile(r'^会话面板\s+Tutor'))).to_have_count(0)
    expect(page.get_by_text('有待复习内容', exact=True)).to_have_count(0)

    page.get_by_text('SQL 进阶实验', exact=True).first.click()
    expect(page.locator('.la-apprentice')).to_be_visible()
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    expect(page.locator('[data-stage-goal]')).to_have_count(0)
    assert not errors, 'Browser runtime errors detected:\n' + '\n'.join(errors)


if __name__ == '__main__':
    with web_profile(host='native-abc-host.mjs') as (page, url, base):
        check_abc(page, url, base)
    print('Phases A, B, C (F1-F6) and M2 apprentice verified in real DSH Web + Chromium.')

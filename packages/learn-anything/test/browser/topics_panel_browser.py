"""Verify the left-sidebar Learning Topics overview panel in real DSH Web + Chromium."""
from playwright.sync_api import expect

from tutor_host import check_contrast, sign_in, web_profile


def check_composition_keys(field, draft):
    # Synthetic IME events cover the composition flag and the Safari 229 fallback.
    for flags in ({"isComposing": True}, {"keyCode": 229}):
        prevented = field.evaluate("""(input, flags) => {
          const dispatch = key => input.dispatchEvent(new KeyboardEvent('keydown', {
            key, bubbles: true, cancelable: true, ...flags
          }))
          dispatch('Escape')
          return !dispatch('Enter')
        }""", flags)
        expect(field).to_have_value(draft)
        assert prevented, "Confirming a candidate must not submit the form"


def check_topics_panel(page, url, base):
    errors = []
    allow_409 = False
    page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))

    def on_console(msg):
        if msg.type == 'error':
            if allow_409 and 'status of 409' in msg.text:
                return
            errors.append(f'console.error: {msg.text}')

    page.on('console', on_console)

    sign_in(page, url)

    # 1. Left-sidebar Learn entry and due badge ('1' from seeded SQL topic).
    nav_btn = page.locator('button:has([data-testid="learn-topics-nav-icon"])').first
    expect(nav_btn).to_be_visible(timeout=15000)
    expect(nav_btn).to_have_accessible_name('学习')
    badge = page.locator('[data-testid="learn-topics-badge"]').first
    expect(badge).to_be_visible(timeout=15000)
    expect(badge.locator('[aria-hidden="true"]')).to_have_text('1')
    expect(badge).to_have_attribute('title', '1 个主题待复习')

    # 2. Open .la-topics-panel and verify seeded SQL row + openQuestion spoiler isolation.
    nav_btn.click()
    panel = page.locator('.la-topics-panel')
    expect(panel).to_be_visible(timeout=15000)

    expect(panel.locator('h1')).to_have_text('学习')
    sql_row = panel.locator('[data-topic-status="review"]').filter(has_text='SQL')
    expect(sql_row).to_be_visible(timeout=15000)
    expect(sql_row).to_contain_text('已掌握 0/2')
    expect(sql_row).to_contain_text('今日待复习 1 项')
    expect(panel.get_by_text('Which rows have an ID?')).to_have_count(0)
    assert 'Which rows have an ID?' not in panel.inner_text()

    # 3. Filter tabs check: review -> 1 row, plan -> 0 rows + empty state, all -> 1 row.
    panel.locator('[data-filter="review"]').click()
    expect(sql_row).to_be_visible()
    expect(panel.locator('[data-topic-status]')).to_have_count(1)

    panel.locator('[data-filter="plan"]').click()
    expect(panel.locator('[data-topic-status]')).to_have_count(0)
    expect(panel.locator('.la-topics-empty, .la-empty, [data-empty], [data-testid="topics-empty"]').first).to_be_visible()

    panel.locator('[data-filter="all"]').click()
    expect(sql_row).to_be_visible()
    expect(panel.locator('[data-topic-status]')).to_have_count(1)

    # 4. Create a new topic ('Rust 异步') and verify navigation into the new learn-tutor session.
    panel.locator('[data-action="new-topic"]').first.click()
    new_input = page.locator('[data-testid="new-topic-input"]')
    expect(new_input).to_be_visible()
    new_input.fill('Rust 异步')
    check_composition_keys(new_input, 'Rust 异步')
    page.locator('[data-action="create-topic"]').click()

    expect(panel).to_have_count(0, timeout=15000)
    expect(page.locator('[contenteditable="true"]:visible').first).to_be_visible(timeout=15000)
    if not page.locator('.la-learning:visible').count():
        expand = page.locator('[data-sidebar-right-expand]:visible')
        if expand.count():
            expand.first.click()
        expect(page.locator('.la-learning:visible, [data-sidebar-right-guide-entry="corilo-learn"]:visible').first).to_be_visible(timeout=15000)

    # 5. Return to .la-topics-panel: verify both SQL (review) and Rust 异步 (plan), filter, and rename.
    nav_btn.click()
    expect(panel).to_be_visible(timeout=15000)
    sql_row = panel.locator('[data-topic-status="review"]').filter(has_text='SQL')
    rust_row = panel.locator('[data-topic-status="plan"]').filter(has_text='Rust 异步')
    expect(sql_row).to_be_visible(timeout=15000)
    expect(rust_row).to_be_visible(timeout=15000)

    panel.locator('[data-filter="plan"]').click()
    expect(rust_row).to_be_visible()
    expect(sql_row).to_have_count(0)

    panel.locator('[data-filter="all"]').click()
    expect(sql_row).to_be_visible()
    expect(rust_row).to_be_visible()

    rust_row.locator('[data-action="rename-topic"]').click()
    rename_input = page.locator('[data-testid="rename-topic-input"]')
    expect(rename_input).to_be_visible()
    rename_input.fill('Rust 并发')
    check_composition_keys(rename_input, 'Rust 并发')
    page.locator('[data-action="save-rename"]').click()

    renamed_row = panel.locator('[data-topic-status="plan"]').filter(has_text='Rust 并发')
    expect(renamed_row).to_be_visible(timeout=15000)
    expect(panel.locator('[data-topic-status="plan"]').filter(has_text='Rust 异步')).to_have_count(0)

    # Duplicate rename surfaces localized Chinese conflict copy rather than raw English, and Escape cancels cleanly.
    renamed_row.locator('[data-action="rename-topic"]').click()
    rename_input = page.locator('[data-testid="rename-topic-input"]')
    expect(rename_input).to_be_visible()
    rename_input.fill('SQL')
    allow_409 = True
    try:
        page.locator('[data-action="save-rename"]').click()
        alert = panel.locator('.la-topics-alert[role="alert"]')
        expect(alert).to_have_text('已经有同名主题了，换一个名字吧。', timeout=10000)
    finally:
        allow_409 = False
    rename_input.press('Escape')
    expect(rename_input).to_have_count(0)

    # ARIA tablist keyboard navigation: ArrowRight moves to 'review', Home returns to 'all'.
    all_tab = panel.locator('[data-filter="all"]')
    review_tab = panel.locator('[data-filter="review"]')
    all_tab.focus()
    all_tab.press('ArrowRight')
    expect(review_tab).to_have_attribute('aria-selected', 'true')
    expect(review_tab).to_be_focused()
    expect(renamed_row).to_have_count(0)
    review_tab.press('Home')
    expect(all_tab).to_have_attribute('aria-selected', 'true')
    expect(all_tab).to_be_focused()
    expect(renamed_row).to_be_visible()

    # Explicit host themes, translucent status badges, title bar overlay and stale responses.
    for dark in [True, False]:
        page.evaluate("""dark => {
          for (const el of [document.documentElement, document.body])
            el.toggleAttribute('data-ds-dark-theme', dark)
        }""", dark)
        page.wait_for_timeout(260)
        ratio = check_contrast(page, '.la-topics-panel button.la-primary, .la-topic-badge, .la-topic-hint, .la-topic-chip')
        icon = check_contrast(page, '.la-topics-panel .la-icon svg', 3)
        print(f'Contrast (dark={dark}) text {ratio:.2f}, icon {icon:.2f}')
    for clearance, top in [(52, 52), (0, 24)]:
        padding = panel.evaluate("""(el, clearance) => {
          el.style.setProperty('--dsh-frame-top-clearance', clearance+'px')
          return getComputedStyle(el).paddingTop
        }""", clearance)
        assert padding == f'{top}px', padding
    panel.evaluate("el => el.style.removeProperty('--dsh-frame-top-clearance')")

    pending = []
    pattern = '**/api/learn-anything/topics/open'
    page.route(pattern, lambda route: pending.append(route))
    open_sql = sql_row.locator('[data-action="open-topic"]')
    open_rust = renamed_row.locator('[data-action="open-topic"]')
    with page.expect_request(pattern):
        open_sql.click()
    expect(open_sql).to_be_disabled()
    expect(open_rust).to_be_enabled()
    with page.expect_request(pattern):
        open_rust.click()
    expect(open_sql).to_be_disabled()
    expect(open_rust).to_be_disabled()
    assert len(pending) == 2
    pending[1].fulfill(json={'ok': False, 'error': {'code': 'UNKNOWN'}})
    expect(open_rust).to_be_enabled()
    expect(open_sql).to_be_disabled()
    alert = panel.locator('[role="alert"]').inner_text()
    pending[0].fulfill(json={'ok': True, 'value': {'sessionId': 'tutor-flow'}})
    expect(open_sql).to_be_enabled()
    expect(panel.locator('[role="alert"]')).to_have_text(alert)
    page.unroute(pattern)

    # 6. Fresh chat on 'Rust 并发', then resume original 'tutor-flow' session on 'SQL' ('进入复习').
    renamed_row.locator('[data-action="fresh-topic"]').click()
    expect(panel).to_have_count(0, timeout=15000)
    expect(page.locator('[contenteditable="true"]:visible').first).to_be_visible(timeout=15000)
    expect(page.get_by_text('Visitor example ready.', exact=True)).to_have_count(0)

    nav_btn.click()
    expect(panel).to_be_visible(timeout=15000)
    sql_row = panel.locator('[data-topic-status="review"]').filter(has_text='SQL')
    open_sql = sql_row.locator('[data-action="open-topic"]')
    expect(open_sql).to_be_visible(timeout=15000)
    expect(open_sql).to_contain_text('进入复习')
    expect(badge).to_be_visible()
    open_sql.click()

    expect(panel).to_have_count(0, timeout=15000)
    expect(page.get_by_text('Visitor example ready.', exact=True)).to_be_visible(timeout=15000)
    expect(page.locator('.la-simulate')).to_contain_text('3 rows remain')

    # Clicking 「进入复习」 opens the session without auto-sending; clicking the review chip starts the review and answering clears the badge.
    expect(badge).to_be_visible()
    page.locator('.la-chip').first.click()
    expect(page.get_by_text('Review started.', exact=True)).to_be_visible(timeout=20000)
    editor = page.locator('[contenteditable="true"]:visible').first
    editor.fill('COUNT(*) counts every order.')
    editor.press('Enter')
    expect(page.get_by_text('Recall recorded.', exact=True)).to_be_visible(timeout=20000)
    expect(page.locator('[data-testid="learn-topics-badge"]')).to_have_count(0, timeout=15000)

    # 7. Return to .la-topics-panel, verify SQL transitioned to 'continue', check English locale, and check 390/320px layout.
    nav_btn.click()
    expect(panel).to_be_visible(timeout=15000)
    expect(panel.locator('[data-topic-status="continue"]').filter(has_text='SQL')).to_be_visible(timeout=15000)
    expect(panel.locator('[data-topic-status]')).to_have_count(2, timeout=15000)

    page.get_by_role('button', name='账号菜单', exact=True).click()
    page.get_by_role('menuitem', name='设置', exact=True).click()
    page.get_by_role('button', name='中文', exact=True).click()
    page.get_by_role('menuitem', name='English', exact=True).click()
    page.get_by_role('button', name='Close', exact=True).last.click()
    expect(nav_btn).to_have_accessible_name('learn')
    expect(panel.locator('h1')).to_have_text('learn')
    expect(panel.locator('[data-action="new-topic"]')).to_contain_text('New topic')

    for width, height in [(390, 844), (320, 680)]:
        page.set_viewport_size({'width': width, 'height': height})
        expect(panel).to_be_visible()
        assert panel.evaluate('el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1'), (
            f'Horizontal overflow at {width}px: '
            + str(panel.evaluate('el => ({ clientWidth: el.clientWidth, scrollWidth: el.scrollWidth })'))
        )

    too_small = panel.locator('button:visible').evaluate_all(
        """buttons => buttons
            .filter(el => el.offsetWidth > 0 && (el.offsetWidth < 44 || el.offsetHeight < 44))
            .map(el => [el.textContent.trim() || el.getAttribute('aria-label') || el.className, el.offsetWidth, el.offsetHeight])"""
    )
    assert not too_small, f'Buttons smaller than 44x44 at 320px: {too_small}'

    assert not errors, 'Browser runtime errors detected:\n' + '\n'.join(errors)
    print('Topics overview panel passed for listing, filters, keyboard tabs, duplicate error i18n, live due-badge sync, dark mode, English locale and 320px layout.')


def run():
    with web_profile() as (page, url, base):
        check_topics_panel(page, url, base)


if __name__ == '__main__':
    run()

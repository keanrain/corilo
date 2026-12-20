"""Verify the left-sidebar Learning Topics overview panel in real DSH Web + Chromium."""
from playwright.sync_api import expect

from tutor_host import sign_in, web_profile


def check_topics_panel(page, url, base):
    errors = []
    page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))

    def on_console(msg):
        if msg.type == 'error':
            errors.append(f'console.error: {msg.text}')

    page.on('console', on_console)

    sign_in(page, url)

    # 1. Left-sidebar Learn entry and due badge ('1' from seeded SQL topic).
    nav_btn = page.locator('button:has([data-testid="learn-topics-nav-icon"])').first
    expect(nav_btn).to_be_visible(timeout=15000)
    badge = page.locator('[data-testid="learn-topics-badge"]').first
    expect(badge).to_be_visible(timeout=15000)
    expect(badge.locator('[aria-hidden="true"]')).to_have_text('1')
    expect(badge).to_have_attribute('title', '1 个主题待复习')

    # 2. Open .la-topics-panel and verify seeded SQL row + openQuestion spoiler isolation.
    nav_btn.click()
    panel = page.locator('.la-topics-panel')
    expect(panel).to_be_visible(timeout=15000)

    sql_row = panel.locator('[data-topic-status="review"]').filter(has_text='SQL')
    expect(sql_row).to_be_visible(timeout=15000)
    expect(sql_row).to_contain_text('已证实 0/2')
    expect(sql_row).to_contain_text('今日保鲜 1 项')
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
    page.locator('[data-action="save-rename"]').click()

    renamed_row = panel.locator('[data-topic-status="plan"]').filter(has_text='Rust 并发')
    expect(renamed_row).to_be_visible(timeout=15000)
    expect(panel.locator('[data-topic-status="plan"]').filter(has_text='Rust 异步')).to_have_count(0)

    # 6. Fresh chat on 'Rust 并发', then resume original 'tutor-flow' session on 'SQL' ('30 秒回访').
    renamed_row.locator('[data-action="fresh-topic"]').click()
    expect(panel).to_have_count(0, timeout=15000)
    expect(page.locator('[contenteditable="true"]:visible').first).to_be_visible(timeout=15000)
    expect(page.get_by_text('Visitor example ready.', exact=True)).to_have_count(0)

    nav_btn.click()
    expect(panel).to_be_visible(timeout=15000)
    sql_row = panel.locator('[data-topic-status="review"]').filter(has_text='SQL')
    open_sql = sql_row.locator('[data-action="open-topic"]')
    expect(open_sql).to_be_visible(timeout=15000)
    expect(open_sql).to_contain_text('30 秒回访')
    open_sql.click()

    expect(panel).to_have_count(0, timeout=15000)
    expect(page.get_by_text('Visitor example ready.', exact=True)).to_be_visible(timeout=15000)
    expect(page.locator('.la-simulate')).to_contain_text('3 rows remain')

    # 7. Responsive narrow viewport check (390x844 and 320x680) while .la-topics-panel is mounted.
    nav_btn.click()
    expect(panel).to_be_visible(timeout=15000)
    expect(panel.locator('[data-topic-status]')).to_have_count(2, timeout=15000)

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
    print('Topics overview panel passed for listing, filters, creation, rename, fresh chat, resume and 320px layout.')


def run():
    with web_profile() as (page, url, base):
        check_topics_panel(page, url, base)


if __name__ == '__main__':
    run()

"""Check local interactions, the responsive comparison and the original learner documents."""
from contextlib import closing
import sqlite3
from playwright.sync_api import expect
from tutor_host import sign_in, web_profile


def documents(base):
    path = base / 'ws/.learn/learner.sqlite'
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        return db.execute('SELECT key, payload FROM documents ORDER BY key').fetchall()


def check_visuals(page, url, base):
    sign_in(page, url)
    page.get_by_text('Visitor lab', exact=True).first.click()
    cards = page.locator('.la-recall')
    expect(cards).to_have_count(2)
    before = documents(base)
    requests = set((base / 'requests').glob('req-*.json'))
    flip = cards.first.get_by_role('button')
    expect(cards.first).not_to_contain_text('所有匹配的行')
    expect(cards.first).to_contain_text('COUNT(*) 统计了什么？')
    flip.press('Enter')
    expect(cards.first).to_contain_text('所有匹配的行')
    expect(cards.first).to_contain_text('结果仍是 3')
    rating = cards.first.get_by_role('radio', name='有点模糊')
    rating.check()
    expect(cards.last.get_by_role('radio')).to_have_count(0)
    cards.last.get_by_role('button').click()
    expect(cards.last.get_by_role('radio', checked=True)).to_have_count(0)
    flip.click()
    expect(cards.first).not_to_contain_text('所有匹配的行')
    flip.click()
    expect(rating).to_be_checked()

    compare = page.locator('.la-compare').filter(has_text='订单与游客订单')
    different = compare.get_by_role('checkbox')
    different.check()
    expect(compare.locator('tbody tr')).to_have_count(1)
    expect(compare.locator('tbody th')).to_have_text('账号 ID')
    different.uncheck()
    expect(compare.locator('tbody tr')).to_have_count(2)
    compare.locator('summary').click()
    example = compare.locator('.la-example').first
    expect(example).not_to_contain_text('游客也可以下单')
    example.get_by_role('radio', name='只属于订单').check()
    example.get_by_role('button').click()
    expect(example).to_contain_text('我的判断 · 只属于订单')
    expect(example).to_contain_text('参考归类 · 同时属于两者')
    expect(example).to_contain_text('游客也可以下单')
    expect(compare.locator('.la-example').last).not_to_contain_text('这笔订单有关联账号')

    simulation = page.locator('.la-simulate')
    simulation.get_by_role('switch').check()
    expect(simulation.locator('.la-preview')).to_contain_text('1 row remains')
    expect(simulation.locator('.la-result > p')).to_have_text('3 rows remain')
    simulation.locator('[data-action="step"]').click()
    expect(simulation.locator('.la-preview')).to_have_count(0)
    expect(simulation.locator('.la-result > p')).to_have_text('1 row remains')

    # Narrow only the chat cards. Opening the right desk can leave a small
    # conversation column even on large monitors.
    page.add_style_tag(content='.la-card { max-width:320px !important; }')
    table = page.locator('.la-table[data-count="4"]')
    expect(table.locator('.la-cell-label').first).to_be_visible()
    assert table.evaluate('el => el.scrollWidth <= el.clientWidth')
    assert cards.first.evaluate('el => el.scrollWidth <= el.clientWidth')
    assert before == documents(base)
    assert requests == set((base / 'requests').glob('req-*.json'))


if __name__ == '__main__':
    with web_profile(host='visual-host.mjs') as profile:
        check_visuals(*profile)
    print('Preview, compare, local prediction and recall passed without changing learner records.')

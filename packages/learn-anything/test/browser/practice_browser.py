"""Real tutor tool starts and settled replies, with a synthetic model."""
import json
import time
from playwright.sync_api import expect
from tutor_host import web_profile, sign_in


def practice(page, url, base):
    sign_in(page, url)
    page.get_by_role('treeitem').filter(has_text='模型部署').first.click()
    expect(page.get_by_text('先看看模型的分层。', exact=True)).to_be_visible()
    calls = []
    page.on('request', lambda r: calls.append(r.post_data_json) if r.url.endswith('/question/interact') else None)
    (base / 'start').touch()
    current = page.locator('.la-practice[data-kind]')
    submit = current.locator('[data-action="answer"]')
    expect(current).to_have_attribute('data-kind', 'single_choice', timeout=15000)
    expect(current.get_by_role('radio')).to_have_count(5)
    expect(submit).to_be_disabled()
    expect(page.locator('[data-question-key]')).to_have_count(0)
    current.locator('label').nth(2).click()
    current.locator('input').nth(2).press('1')
    expect(current.locator('input').first).to_be_checked()
    current.locator('input').first.press('b')
    expect(current.locator('input').nth(1)).to_be_focused()
    expect(current.get_by_role('radio', checked=True)).to_have_count(1)
    expect(current.locator('label').first).to_have_attribute('data-checked', 'false')
    expect(current.locator('label').nth(1)).to_have_attribute('data-checked', 'true')
    page.wait_for_function('''() => {
      const el = document.querySelector('.la-practice[data-kind]')
      if (!el) return false
      const [a, b] = [...el.querySelectorAll('label')].map(option => getComputedStyle(option))
      return Boolean(a && b && a.backgroundColor !== b.backgroundColor && a.borderColor !== b.borderColor)
    }''', timeout=5000)
    hint = current.locator('[data-action="hint"]')
    hint.click()
    expect(current.locator('.la-clue')).to_contain_text('调度顺序')
    hint.click()
    expect(current.locator('.la-clue')).to_have_count(0)
    submit.evaluate('(b) => { b.click(); b.click() }')
    feedback = page.locator('.la-feedback')
    expect(feedback.first).to_contain_text('关键在于改变了计算本身', timeout=10000)
    receipt = page.locator('.la-receipt')
    expect(receipt.first).to_contain_text('用过提示')
    receipt.first.locator('summary').click()
    expect(receipt.first.locator('.la-mine')).to_have_text('计算与优化层')
    feedback.first.locator('summary').click()
    expect(feedback.first).to_contain_text('FP16')
    assert len([x for x in calls if x['action'] == 'answer']) == 1

    expect(current).to_have_attribute('data-kind', 'multiple_choice')
    page.set_viewport_size({'width': 390, 'height': 844})
    current.locator('label').first.click()
    current.locator('input').last.press('Space')
    expect(current.get_by_role('checkbox', checked=True)).to_have_count(2)
    assert current.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    assert submit.bounding_box()['height'] >= 44
    current.locator('input').last.press('Enter')
    expect(current).to_have_attribute('data-kind', 'reflection')
    explanation = '权重占用的位数变少。\n另算元数据。'
    field = current.get_by_role('textbox')
    expect(field).to_have_css('font-size', '16px')
    field.fill('   ')
    expect(submit).to_be_disabled()
    field.fill(explanation)
    page.set_viewport_size({'width': 1250, 'height': 800})
    expect(field).to_have_value(explanation)
    submit.click()
    expect(current).to_contain_text('要再写一段吗')
    field.fill('不应提交的内容')
    current.locator('[data-action="skip"]').click()
    expect(current).to_contain_text('这次想直接看讲解吗')
    current.locator('label').first.click()
    # Simulate a client where the custom form cannot attach to the next tool.
    def no_card(route):
        if route.request.post_data_json['action'] == 'open':
            route.abort()
        else:
            route.continue_()
    page.route('**/question/interact', no_card)
    current.locator('[data-action="explain"]').click()
    expect(feedback).to_have_count(2)
    expect(feedback.last).to_contain_text('从一个例子开始')
    panel = page.locator('[data-question-key]')
    expect(panel).to_contain_text('改变了权重精度', timeout=15000)
    expect(current).to_have_count(0)
    expect(panel.get_by_role('radio', checked=True)).to_have_count(0)
    panel.get_by_role('radio', name='量化').click()
    panel.get_by_role('button', name='提交', exact=True).click()
    expect(page.get_by_text('练习已结束。', exact=True)).to_be_visible()
    expect(current).to_have_count(0)
    expect(receipt).to_have_count(6)
    for _ in range(50):
        if (base / 'responses').exists():
            break
        time.sleep(.1)
    results = json.loads((base / 'responses').read_text())
    single, review, multi, note, skipped, demo, reviewed, fallback = results
    assert fallback['selected'] == ['量化']
    assert single['hinted'] and single['selected'] == ['计算与优化层']
    assert review['original'] == single and reviewed['original'] == demo
    assert multi['selected'] == ['降低精度', '融合算子']
    assert note['answer'] == explanation and skipped['action'] == 'skip'
    assert demo['action'] == 'explain' and 'selected' not in demo
    assert '不应提交' not in json.dumps(results, ensure_ascii=False)
    assert not (base / 'ws/.learn/learner.sqlite').exists()
    editor = page.locator('[contenteditable=true]:visible').first
    try_again = feedback.last.locator('.la-retry')
    expect(try_again).to_be_enabled()
    editor.fill('保留聊天草稿')
    expect(try_again).to_be_enabled()
    expect(try_again).to_have_attribute('title', '点了会先放进输入框，不会覆盖附件，也不会自动发送。')
    try_again.click()
    expect(editor).to_contain_text('保留聊天草稿')
    expect(editor).to_contain_text('换一个情境让我再试一次')
    sent = len(calls)
    page.reload()
    expect(receipt).to_have_count(6, timeout=12000)
    expect(current).to_have_count(0)
    expect(feedback).to_have_count(2)
    assert len(calls) == sent


if __name__ == '__main__':
    with web_profile(host='practice-host.mjs') as args:
        practice(*args)
    print('Tutor practice passed for interactive answers, receipts, feedback, skips, draft safety and read-only replay.')

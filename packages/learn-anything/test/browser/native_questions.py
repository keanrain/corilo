"""Exercise DSH's native question fallback in a real tutor session."""
import json

from playwright.sync_api import expect

from tutor_host import sign_in, web_profile


def check_questions(page, url, base):
    sign_in(page, url)
    page.get_by_text('模型计算', exact=True).first.click()
    panel = page.locator('[data-question-key]')
    submit = panel.get_by_role('button', name='提交', exact=True)

    expect(panel).to_contain_text('算子')
    expect(panel.get_by_role('radio')).to_have_count(5)
    expect(panel.get_by_role('radio', checked=True)).to_have_count(0)
    page.set_viewport_size({'width': 390, 'height': 844})
    expect(panel).to_be_visible()
    assert panel.evaluate('el => el.clientWidth <= innerWidth && el.scrollWidth <= el.clientWidth + 1')
    panel.get_by_role('radio', name='运行时层').click()
    selected = panel.get_by_role('radio', name='计算与优化层')
    selected.press('Space')
    expect(selected).to_be_checked()
    expect(panel.get_by_role('radio', checked=True)).to_have_count(1)
    submit.click()

    expect(panel.get_by_role('checkbox')).to_have_count(3)
    panel.get_by_role('checkbox', name='权重量化').click()
    panel.get_by_role('checkbox', name='算子融合').click()
    expect(panel.get_by_role('checkbox', checked=True)).to_have_count(2)
    submit.click()

    expect(panel).to_contain_text('自己的话')
    answer = '量化减少权重的位数。\n融合减少中间数据的读写。'
    panel.get_by_role('textbox').fill(answer)
    submit.click()

    expect(panel).to_contain_text('其他想补充')
    panel.get_by_role('button', name='跳过', exact=True).click()
    expect(panel).to_contain_text('再练习')
    panel.get_by_role('button', name='放弃整组问题').click()
    expect(panel).to_have_count(0)
    expect(page.get_by_text('已结束练习。', exact=True)).to_be_visible()

    # Check the values the model actually received, including skip vs cancel.
    requests = (json.loads(p.read_text()) for p in sorted((base / 'requests').glob('req-*.json')))
    messages = [req['messages'] for req in requests if req.get('tools')][-1]
    results = [block for msg in messages for block in msg['content'] if block['type'] == 'tool_result']
    assert len(results) == 5
    assert not any(result['is_error'] for result in results[:4])
    answers = [json.loads(result['content'][0]['text'])['answers'] for result in results[:4]]
    assert answers == [
        [{'id': 'layer', 'selected': ['计算与优化层']}],
        [{'id': 'choices', 'selected': ['权重量化', '算子融合']}],
        [{'id': 'notes', 'selected': [], 'custom': answer}],
        [{'id': 'later', 'selected': []}],
    ], answers
    assert results[-1]['is_error'] and 'cancelled ask_user_question' in results[-1]['content'][0]['text']


if __name__ == '__main__':
    with web_profile(host='native-host.mjs') as profile:
        check_questions(*profile)
    print('DSH native questions passed for single and multiple choices, multiline answers, skipping and cancellation.')

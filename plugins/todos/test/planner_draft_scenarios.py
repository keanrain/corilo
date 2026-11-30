"""Draft recovery and known write failures through the real Planner panel."""
import re
from playwright.sync_api import expect


def reload_planner(page):
    page.once('dialog', lambda dialog: dialog.accept())
    page.reload()
    intro = page.get_by_role('button', name=re.compile(r'^(Continue|继续)$'))
    close = page.get_by_role('button', name=re.compile(r'^(Close|关闭)$'))
    intro.or_(close).first.wait_for()
    if intro.is_visible():
        intro.click()
    close.click()
    page.get_by_role('button', name='待办', exact=True).click()


def reject_once(page, method):
    def reject(route):
        route.fulfill(json={'ok': False, 'error': {
            'code': 'schedule/400', 'message': '合成写入失败',
        }})
    page.route('**/api/corilo-todos/v2/' + method, reject, times=1)


def exercise_task_drafts(page):
    create = page.get_by_role('button', name='新建任务', exact=True)
    form = page.get_by_role('form', name='事项详情', exact=True)
    title = form.get_by_label('标题', exact=True)
    body = form.get_by_label('说明', exact=True)
    dates = form.get_by_role('button', name='日期设置', exact=True)
    picker = form.get_by_role('button', name='选择清单', exact=True)
    submit = form.get_by_role('button', name='创建', exact=True)
    name = '评审合成草稿'
    paragraphs = '第一段 讨论议程\n\n第二段 待确认的问题\n\n第三段 交付事项'
    create.click()
    title.fill(name)
    body.fill(paragraphs)
    picker.click()
    form.get_by_role('button', name='新建清单', exact=True).click()
    form.get_by_label('清单名称', exact=True).fill('评审')
    form.get_by_role('button', name='创建并选中', exact=True).click()
    expect(picker).to_contain_text('评审')
    picker.click()
    form.get_by_role('button', name='收集箱', exact=True).click()
    expect(picker).to_contain_text('收集箱')
    picker.click()
    form.get_by_role('button', name='评审', exact=True).click()
    dates.click()
    form.get_by_label('计划日期', exact=True).fill('2030-05-15')
    form.get_by_role('combobox', name='截止类型', exact=True).select_option('instant')
    form.get_by_label('截止日期', exact=True).fill('2030-05-17')
    form.get_by_label('截止时间', exact=True).fill('18:00')
    picker.click()
    form.get_by_role('button', name='评审', exact=True).click()
    expect(form.get_by_label('截止时间', exact=True)).to_have_value('18:00')
    form.get_by_role('button', name='应用日期', exact=True).click()
    expect(dates).to_contain_text('15')
    expect(dates).to_contain_text('17')
    expect(dates).to_contain_text('18:00')
    form.get_by_role('button', name='选择优先级', exact=True).click()
    form.get_by_role('combobox', name='优先级', exact=True).select_option('high')
    body.focus()
    body.press('Control+Home')
    body.press('ArrowRight')
    body.press('Shift+ArrowRight')
    selection = body.evaluate('el => [el.selectionStart, el.selectionEnd]')
    assert selection == [1, 2]
    form.get_by_role('button', name='关闭详情', exact=True).click()
    expect(form).to_have_count(0)
    create.click()
    expect(body).to_have_value(paragraphs)
    expect(body).to_be_focused()
    assert body.evaluate('el => [el.selectionStart, el.selectionEnd]') == selection

    # Reload while the draft is open, then explicitly reopen the same editor.
    reload_planner(page)
    if not form.is_visible():
        create.click()
    expect(title).to_have_value(name)
    expect(body).to_have_value(paragraphs)
    expect(body).to_be_focused()
    assert body.evaluate('el => [el.selectionStart, el.selectionEnd]') == selection
    expect(picker).to_contain_text('评审')
    expect(form.get_by_role('button', name='选择优先级', exact=True)).to_contain_text('高')
    dates.click()
    expect(form.get_by_label('计划日期', exact=True)).to_have_value('2030-05-15')
    expect(form.get_by_label('截止日期', exact=True)).to_have_value('2030-05-17')
    expect(form.get_by_label('截止时间', exact=True)).to_have_value('18:00')
    # A half-entered reminder has no server timestamp yet. The draft must
    # nevertheless recover both the open date panel and its unconfirmed input.
    form.get_by_label('提醒日期', exact=True).fill('2030-05-14')
    expect(form.get_by_label('提醒时间', exact=True)).to_have_value('')
    reload_planner(page)
    expect(form.get_by_label('提醒日期', exact=True)).to_have_value('2030-05-14')
    expect(form.get_by_label('提醒时间', exact=True)).to_have_value('')
    form.get_by_role('button', name='取消日期设置', exact=True).click()
    reject_once(page, 'tasks/create')
    submit.click()
    expect(form.get_by_role('alert')).to_contain_text('合成写入失败')
    expect(body).to_have_value(paragraphs)
    submit.click()
    expect(form).to_have_count(0)

    # A success clears the draft even across reload; discard does the same.
    reload_planner(page)
    create.click()
    expect(title).to_have_value('')
    expect(body).to_have_value('')
    title.fill('明确放弃的草稿')
    form.get_by_role('button', name='放弃草稿', exact=True).click()
    expect(form).to_have_count(0)
    reload_planner(page)
    create.click()
    expect(title).to_have_value('')
    form.get_by_role('button', name='关闭详情', exact=True).click()

    side = page.get_by_role('complementary', name='任务视图')
    side.get_by_role('button', name='评审', exact=True).click()
    row = page.get_by_role('button', name=name, exact=True)
    expect(row).to_have_count(1)
    row.click()
    expect(form.get_by_role('button', name='保存', exact=True)).to_have_count(0)
    reject_once(page, 'tasks/update')
    new_body = paragraphs + '\n\n自动保存失败后重试'
    body.fill(new_body)
    expect(form.get_by_role('alert')).to_contain_text('合成写入失败')
    expect(body).to_have_value(new_body)
    form.get_by_role('button', name='关闭详情', exact=True).click()
    expect(form).to_have_count(0)
    row.click()
    expect(body).to_have_value(new_body)
    expect(form.get_by_role('alert')).to_contain_text('合成写入失败')
    dates.click()
    form.get_by_label('计划日期', exact=True).fill('2030-05-16')
    form.get_by_role('button', name='应用日期', exact=True).click()
    expect(form.get_by_role('status')).to_contain_text('已保存')
    form.get_by_role('button', name='关闭详情', exact=True).click()
    row.click()
    expect(body).to_have_value(new_body)
    form.get_by_role('button', name='关闭详情', exact=True).click()
    row.click()
    dates.click()
    expect(form.get_by_label('计划日期', exact=True)).to_have_value('2030-05-16')
    form.get_by_role('button', name='取消日期设置', exact=True).click()
    form.get_by_role('button', name='关闭详情', exact=True).click()
    side.get_by_role('button', name='今天', exact=True).click()

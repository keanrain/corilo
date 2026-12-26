"""Planner sessions retain the full UI across locale switches."""
from playwright.sync_api import expect
from browser_host import planner_page


def switch_language(page, current, target):
    page.get_by_role('button', name='Account menu' if current == 'English' else '账号菜单', exact=True).click()
    page.get_by_role('menuitem', name='Settings' if current == 'English' else '设置', exact=True).click()
    page.get_by_role('button', name=current, exact=True).click()
    page.get_by_role('menuitem', name=target, exact=True).click()
    page.get_by_role('button', name='关闭' if target == '中文' else 'Close', exact=True).last.click()


with planner_page(english=True) as page:
    title = '保存 user content'
    quick = page.get_by_role('textbox', name='Quick add task', exact=True)
    quick.fill(title)
    page.locator('.planner-brand-actions summary').click()
    page.get_by_role('button', name='Todo settings', exact=True).click()
    expect(page.locator('.corilo-todos-settings')).to_contain_text('Browser alert permission')
    page.get_by_role('button', name='Close', exact=True).last.click()
    expect(quick).to_have_value(title)
    switch_language(page, 'English', '中文')
    quick = page.get_by_role('textbox', name='快速添加任务', exact=True)
    expect(quick).to_have_value(title)
    quick.press('Enter')
    page.get_by_role('button', name=title, exact=True).click()
    form = page.get_by_role('form', name='事项详情')
    body = '未保存 is user content\n\nSecond paragraph'
    form.get_by_label('说明', exact=True).fill(body)
    switch_language(page, '中文', 'English')
    form = page.get_by_role('form', name='Item details')
    expect(form.get_by_label('Title', exact=True)).to_have_value(title)
    expect(form.get_by_label('Description', exact=True)).to_have_value(body)
    form.get_by_role('button', name='Close details', exact=True).click()
    page.get_by_role('button', name='Calendar', exact=True).click()
    expect(page.locator('.fc')).to_be_visible()
    for name in ['week', 'day', 'list', 'month']:
        page.locator('.fc').get_by_role('button', name=name, exact=True).click()

print('PASS Planner language switching, user text, calendar views')

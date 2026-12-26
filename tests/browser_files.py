"""Files shelf: save, persist across reload, open in another tool, remove."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
FIXTURES = ROOT / "tests" / "fixtures"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def open_files(page):
    page.locator(".files-button").click()
    expect(page.locator("#filesDialog")).to_be_visible()


def close_files(page):
    page.keyboard.press("Escape")
    expect(page.locator("#filesDialog")).to_be_hidden()


def file_action(page, row, action):
    row.locator(".files-more").click()
    page.locator(".files-actions " + action).click()


def check_columns(container, headings):
    expect(container.locator('.file-columns > span')).to_have_text(headings)
    assert container.evaluate("""root => {
      const header = root.querySelector('.file-columns');
      const rows = root.querySelectorAll('.files-item, .saved-picker__row');
      return rows.length > 0 && [...rows].every(row => {
        const cells = row.querySelectorAll('.files-item__text, .saved-picker__name, .file-size, .file-type');
        return cells.length === 3 && [...cells].every((cell, i) => {
          const column = header.querySelectorAll('span')[i].getBoundingClientRect();
          const value = cell.getBoundingClientRect();
          return cell.textContent && Math.abs(column.left - value.left) < 1 &&
            Math.abs(column.right - value.right) < 1;
        });
      });
    }""")


def check_saved_picker(browser, origin):
    context = browser.new_context(locale="ru-RU", viewport={"width": 1150, "height": 880})
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('filechooser', lambda _: errors.append('unexpected native chooser'))
    page.on('request', lambda req: errors.append(req.url) if not req.url.startswith((origin, 'blob:', 'data:')) else None)
    page.goto(origin + '/szhat-foto/')
    picker = page.locator('.saved-picker')
    toggle = picker.locator('summary')
    rows = picker.locator('.saved-picker__row')

    def drag_into_tool(source):
        # Move far enough to start a native drag before crossing the modal.
        source.scroll_into_view_if_needed()
        box = source.bounding_box()
        page.mouse.move(box['x'] + 30, box['y'] + 14)
        page.mouse.down()
        page.mouse.move(box['x'] + 65, box['y'] + 14, steps=6)
        expect(page.locator('#filesDialog')).to_be_hidden()
        target = page.locator('#dropzone').bounding_box()
        page.mouse.move(target['x'] + 60, target['y'] + 60, steps=16)
        page.mouse.up()

    expect(picker).to_be_hidden()
    page.evaluate("""async () => {
      const {saveFiles} = await import('/shared/files.js');
      const canvas = document.createElement('canvas');
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      await saveFiles([{blob, filename:'First.PNG'}, {blob, filename:'Second.png'}]);
      await saveFiles([{blob: new Blob(['notes'], {type:'text/plain'}), filename:'Notes.txt'}]);
    }""")
    expect(toggle).to_contain_text('Из сохранённых')
    toggle.click()
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text('First.PNG')
    check_columns(picker, ['Имя', 'Размер', 'Тип'])
    expect(rows.first.locator('.file-type')).to_have_text('PNG')
    open_files(page)
    expect(page.locator('#filesList .files-item:visible')).to_have_count(2)
    check_columns(page.locator('#filesDialog'), ['Имя', 'Размер', 'Тип'])
    expect(page.locator('#filesList')).not_to_contain_text('Notes.txt')
    expect(page.locator('.files-selection')).to_be_hidden()
    close_files(page)
    for box in picker.get_by_role('checkbox').all():
        box.check()
    drag_into_tool(rows.first)
    expect(page.locator('.queue-item')).to_have_count(2)
    expect(page.locator('.queue-item').first).to_contain_text('First.PNG')
    expect(page.locator('.files-button__count')).to_have_text('2')

    # The header modal must release the drop target during an actual mouse drag.
    page.goto(origin + '/foto-v-pdf/')
    open_files(page)
    page.locator('#filesDialog .file-columns input').check()
    expect(page.locator('.files-selection')).to_contain_text('2 файла')
    drag_into_tool(page.locator('.files-item__text').first)
    expect(page.locator('.queue-item')).to_have_count(2)
    expect(page.locator('.queue-item').first).to_have_attribute('title', 'First.PNG')
    page.goto(origin + '/obrezat-foto/')
    open_files(page)
    source = page.locator('.files-item__text', has_text='Second.png')
    drag_into_tool(source)
    expect(page.locator('#filesDialog')).to_be_hidden()
    expect(page.locator('body')).to_have_attribute('data-has-file', 'true')
    page.locator('#cropBtn').click()
    expect(page.locator('#resultName')).to_have_text('Second.png')

    # Renaming or deleting in the shelf updates the picker without reloading.
    page.goto(origin + '/en/crop-image/')
    toggle.click()
    open_files(page)
    item = page.locator('.files-item', has_text='Second.png')
    file_action(page, item, '.rename-file')
    page.locator('.rename-dialog input').fill('Updated')
    page.locator('.rename-dialog [type=submit]').click()
    expect(rows.last).to_contain_text('Updated.png')
    page.locator('.files-scope').select_option('all')
    file_action(page, page.locator('.files-item', has_text='Notes.txt'), '.files-delete')
    expect(page.locator('.files-item')).to_have_count(2)
    page.locator('.files-toast__action').click()
    expect(page.locator('.files-item')).to_have_count(3)
    close_files(page)

    page.set_viewport_size({"width": 320, "height": 740})
    page.goto(origin + '/en/photos-to-pdf/')
    expect(toggle).to_contain_text('From saved files')
    expect(toggle).to_be_visible()
    toggle.press('Space')
    check_columns(picker, ['Name', 'Size', 'Type'])
    picker.get_by_role('checkbox').last.press('Space')
    picker.locator('.saved-picker__add').click()
    expect(page.locator('.queue-item')).to_have_count(1)
    expect(page.locator('.queue-item')).to_have_attribute('title', 'Updated.png')
    # A saved PDF is accessible from the save confirmation even though this
    # tool only accepts photos. Reopening from the header restores the filter.
    page.locator('#buildBtn').click()
    save = page.locator('.save-to-files')
    save.click()
    expect(save).to_have_attribute('data-state', 'saved')
    save.click()
    expect(page.locator('#filesDialog')).to_be_visible()
    expect(page.locator('.files-scope')).to_have_value('all')
    pdf = page.locator('.files-item', has_text='.pdf')
    expect(pdf).to_have_count(1)
    check_columns(page.locator('#filesDialog'), ['Name', 'Size', 'Type'])
    expect(pdf.locator('.file-type')).to_have_text('PDF')
    expect(page.locator('.files-item', has_text='Notes.txt').locator('.file-size')).to_have_text('5 B')
    close_files(page)
    open_files(page)
    expect(pdf).to_have_count(0)
    page.locator('.files-scope').select_option('all')
    file_action(page, pdf, '.files-delete')
    expect(pdf).to_have_count(0)
    close_files(page)
    page.goto(origin + '/en/translate-subtitles/')
    expect(picker).to_be_hidden()
    open_files(page)
    expect(page.locator('.files-empty')).to_contain_text('No compatible files')
    expect(page.locator('#filesDialog .file-columns')).to_have_count(0)
    expect(page.locator('.files-button__count')).to_be_hidden()
    close_files(page)
    page.goto(origin + '/en/translate-pdf/')
    toggle.click()
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text('Notes.txt')
    rows.click()
    expect(page.locator('#documentText')).to_have_value('notes')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')

    # Mixed batches stay flat and bulk actions cannot affect the hidden video.
    page.goto(origin + '/szhat-foto/')
    page.evaluate("""async () => {
      const {saveFiles} = await import('/shared/files.js');
      const canvas = document.createElement('canvas');
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
      await saveFiles([{blob, filename:'Third.jpeg'},
        {blob:new Blob(['clip'], {type:'video/mp4'}), filename:'Movie.mp4'}]);
    }""")
    expect(page.locator('.files-button__count')).to_have_text('3')
    toggle.click()
    picker.locator('.files-format').select_option('JPG')
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text('Third.jpeg')
    open_files(page)
    files = page.locator('#filesList .files-item')
    expect(files).to_have_count(3)
    expect(page.locator('#filesList')).not_to_contain_text('Movie.mp4')
    formats = page.locator('#filesDialog .files-format')
    expect(formats.locator('option')).to_have_count(3)
    formats.select_option('JPG')
    expect(files).to_have_count(1)
    expect(files.locator('.file-type')).to_have_text('JPG')
    check_columns(page.locator('#filesDialog'), ['Имя', 'Размер', 'Тип'])
    expect(page.locator('.files-group')).to_have_count(0)
    expect(page.locator('.files-selection')).to_be_hidden()
    assert page.evaluate('document.querySelector("#filesDialog").scrollWidth <= innerWidth')
    files.locator('.files-item__text').click()
    expect(page.locator('.queue-item')).to_contain_text('Third.jpeg')
    open_files(page)
    expect(files).to_have_count(3)
    page.locator('.files-scope').select_option('all')
    formats.select_option('MP4')
    expect(files).to_have_count(1)
    expect(files).to_contain_text('Movie.mp4')
    close_files(page)
    open_files(page)
    expect(files).to_have_count(3)
    # Changing the filter clears the selection. Select all only applies to visible rows.
    select_all = page.locator('#filesDialog .file-columns input')
    select_all.check()
    formats.select_option('PNG')
    expect(page.locator('.files-selection')).to_be_hidden()
    expect(select_all).not_to_be_checked()
    select_all.check()
    expect(page.locator('.files-selection')).to_contain_text('2 файла')
    page.once('dialog', lambda dialog: dialog.accept())
    page.locator('.files-selection .files-delete').click()
    expect(files).to_have_count(1)
    expect(files).to_contain_text('Third.jpeg')
    page.locator('.files-scope').select_option('all')
    expect(files).to_have_count(3)
    expect(page.locator('#filesList')).to_contain_text('Movie.mp4')
    expect(page.locator('#filesList')).to_contain_text('Notes.txt')
    close_files(page)
    page.goto(origin + '/')
    open_files(page)
    expect(files).to_have_count(3)
    expect(page.locator('.files-scope')).to_be_hidden()
    files.filter(has_text='Third.jpeg').locator('.files-item__text').click()
    expect(page.locator('.files-targets')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.locator('#filesDialog')).to_be_visible()
    assert not errors, errors
    context.close()


def check_save_and_continue(browser, origin):
    context = browser.new_context(locale="ru-RU", viewport={"width": 1280, "height": 950})
    page = context.new_page()
    page.set_default_timeout(15000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)

    page.goto(origin + "/obrezat-foto/")
    page.locator("#fileInput").set_input_files(str(FIXTURES / "photo-1000x500.png"))
    page.wait_for_function("document.querySelector('#cropCanvas').width > 0")
    page.locator("#cropBtn").click()
    save = page.locator(".save-to-files")
    expect(save).to_be_visible()
    assert save.inner_text().strip() == "Сохранить в файлы"
    page.locator(".rename-file").click()
    field = page.locator(".rename-dialog input")
    expect(page.locator(".rename-dialog .result-name__ext")).to_have_text(".png")
    field.fill("...")
    field.press("Enter")
    expect(field).to_be_visible()
    field.fill("Обложка.png")
    field.press("Enter")
    expect(page.locator("#resultName")).to_have_text("Обложка.png")
    with page.expect_download() as download:
        page.locator("#downloadBtn").click()
    assert download.value.suggested_filename == "Обложка.png"
    original = Path(download.value.path()).read_bytes()
    save.click()
    expect(page.locator(".files-button__count")).to_have_text("1")
    expect(page.locator(".files-toast")).to_contain_text("Сохранено в файлы")
    expect(save).to_contain_text("В файлах")

    # The shelf survives a full reload because it lives in IndexedDB.
    page.reload()
    expect(page.locator(".files-button__count")).to_have_text("1")
    open_files(page)
    item = page.locator(".files-item").first
    expect(item).to_be_visible()
    name = item.locator(".files-item__text strong").inner_text()
    assert name == "Обложка.png", name
    expect(item).not_to_contain_text("Обрезать фото")
    item_id = item.get_attribute("data-id")
    item.locator(".files-more").click()
    expect(page.locator(".files-actions")).to_contain_text("Обрезать фото")
    page.keyboard.press("Escape")
    expect(page.locator(".files-actions")).to_be_hidden()
    expect(page.locator("#filesDialog")).to_be_visible()
    file_action(page, item, ".rename-file")
    field.fill("Отмена")
    field.press("Escape")
    expect(page.locator("#filesDialog")).to_be_visible()
    expect(item.locator("strong")).to_have_text(name)
    file_action(page, item, ".rename-file")
    field.fill("Фото 2026")
    page.locator(".rename-dialog [type=submit]").click()
    expect(item.locator("strong")).to_have_text("Фото 2026.png")
    page.reload()
    open_files(page)
    expect(item).to_have_attribute("data-id", item_id)
    with page.expect_download() as saved:
        file_action(page, item, ".files-download")
    assert saved.value.suggested_filename == "Фото 2026.png"
    assert Path(saved.value.path()).read_bytes() == original

    # A saved image travels into another tool without a download.
    file_action(page, item, ".files-open")
    target = page.locator(".files-target", has_text="Фото в PDF")
    expect(target).to_be_visible()
    target.click()
    expect(page).to_have_url(origin + "/foto-v-pdf/")
    expect(page.locator("body")).to_have_attribute("data-has-file", "true")
    expect(page.locator(".queue-item").first).to_have_attribute("title", "Фото 2026.png")
    expect(page.locator("#filesDialog")).to_be_hidden()

    # Single-item delete can be undone from the toast.
    open_files(page)
    file_action(page, item, ".files-delete")
    expect(page.locator(".files-empty")).to_be_visible()
    expect(page.locator(".files-toast")).to_contain_text("Файл удалён")
    page.locator(".files-toast__action").click()
    expect(page.locator(".files-button__count")).to_have_text("1")

    close_files(page)
    assert not errors, errors
    context.close()


def check_group(browser, origin):
    context = browser.new_context(locale="ru-RU", viewport={"width": 320, "height": 740})
    page = context.new_page()
    page.set_default_timeout(15000)
    page.goto(origin + "/szhat-foto/")
    page.locator("#fileInput").set_input_files([
        str(FIXTURES / "photo-1000x500.png"),
        str(FIXTURES / "photo-with-metadata.png"),
    ])
    page.locator("#compressBtn:enabled").wait_for()
    page.locator("#compressBtn").click()
    expect(page.locator(".save-to-files")).to_be_visible()
    expect(page.locator("#zipBtn")).to_be_enabled()
    page.locator(".rename-file").click()
    fields = page.locator(".rename-dialog input")
    expect(fields).to_have_count(3)
    extensions = page.locator(".rename-dialog .result-name__ext").all_text_contents()
    for i, name in enumerate(["Альфа 1", "Бета", "Архив"]):
        fields.nth(i).fill(name)
    page.locator(".rename-dialog [type=submit]").click()
    with page.expect_download() as result:
        page.locator("#zipBtn").click()
    assert result.value.suggested_filename == "Архив.zip"
    with ZipFile(result.value.path()) as archive:
        assert archive.namelist() == ["Альфа 1" + extensions[0], "Бета" + extensions[1]]
    page.locator(".save-to-files").click()
    expect(page.locator(".files-button__count")).to_have_text("2")
    open_files(page)
    rows = page.locator("#filesList .files-item")
    expect(rows).to_have_count(2)
    expect(page.locator(".files-group")).to_have_count(0)
    file_action(page, rows.last, ".rename-file")
    fields.fill("Гамма")
    fields.press("Enter")
    expect(rows.last.locator("strong")).to_have_text("Гамма" + extensions[1])
    assert page.evaluate("document.querySelector('#filesList').scrollWidth <= document.querySelector('#filesList').clientWidth")
    rows.first.locator("input").check()
    assert page.locator("#filesDialog .file-columns input").evaluate("el => el.indeterminate")
    rows.last.locator("input").check()
    expect(page.locator("#filesDialog .file-columns input")).to_be_checked()
    page.locator(".files-selection .button--primary").click()
    expect(page.locator(".files-target", has_text="Фото в PDF")).to_be_visible()
    expect(page.locator(".files-target", has_text="Обрезать фото")).to_have_count(0)
    page.keyboard.press("Escape")
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator(".files-selection .files-delete").click()
    expect(page.locator(".files-empty")).to_be_visible()
    context.close()



def check_pdf_transfer_status(browser, origin):
    context = browser.new_context(locale="ru-RU", viewport={"width": 1280, "height": 950})
    page = context.new_page()
    page.set_default_timeout(15000)
    page.goto(origin + "/szhat-pdf/")
    page.locator("#fileInput").set_input_files(str(FIXTURES / "merge-a.pdf"))
    expect(page.locator("#fileStatus")).to_be_visible()
    expect(page.locator("#fileStatus")).to_contain_text("merge-a.pdf")
    page.locator("#compressBtn:enabled").wait_for()
    page.locator("#compressBtn").click()
    expect(page.locator(".save-to-files")).to_be_visible()
    page.locator(".save-to-files").click()
    open_files(page)
    item = page.locator(".files-item").first
    file_action(page, item, ".files-open")
    page.locator(".files-target", has_text="Подписать PDF").click()
    expect(page).to_have_url(origin + "/podpisat-pdf/")

    open_files(page)
    item = page.locator(".files-item").first
    file_action(page, item, ".files-open")
    page.locator(".files-target", has_text="Сжать PDF").click()
    expect(page).to_have_url(origin + "/szhat-pdf/")
    expect(page.locator("#fileStatus")).to_be_visible()
    expect(page.locator("#fileStatus")).to_contain_text("merge-a.pdf")
    context.close()

def check_locale_and_redirects(browser, origin):
    context = browser.new_context(locale="en-US", viewport={"width": 1100, "height": 850})
    page = context.new_page()
    page.set_default_timeout(15000)
    page.goto(origin + "/en/crop-image/")
    expect(page.locator(".files-button")).to_have_attribute("aria-label", "My files")
    open_files(page)
    expect(page.locator("#filesTitle")).to_have_text("Files")
    expect(page.locator("#filesDialog")).to_contain_text("Stored only in this browser")
    close_files(page)
    page.locator("#fileInput").set_input_files(FIXTURES / "photo-1000x500.png")
    page.locator("#cropBtn").click()
    page.get_by_role("button", name="Rename", exact=True).click()
    page.get_by_role("textbox", name="File name").fill("Portrait")
    page.get_by_role("button", name="Save", exact=True).click()
    page.locator(".save-to-files").click()
    expect(page.locator(".files-button__count")).to_have_text("1")
    open_files(page)
    page.get_by_role("button", name="Actions for Portrait.png").click()
    page.locator(".files-actions").get_by_role("button", name="Rename").click()
    page.locator(".rename-dialog input").fill("Cover")
    page.locator(".rename-dialog [type=submit]").click()
    expect(page.locator(".files-item strong")).to_have_text("Cover.png")
    close_files(page)

    page.goto(origin + "/podgotovit-fotografii/")
    expect(page).to_have_url(origin + "/en/batch-image-compressor/")
    page.goto(origin + "/en/prepare-photos/")
    expect(page).to_have_url(origin + "/en/batch-image-compressor/")
    page.goto(origin + "/podgotovit-dokumenty/")
    expect(page).to_have_url(origin + "/en/photos-to-pdf/")
    context.close()

    # A Russian browser keeps the old scenario redirects in Russian.
    context = browser.new_context(locale="ru-RU", viewport={"width": 1100, "height": 850})
    page = context.new_page()
    page.set_default_timeout(15000)
    page.goto(origin + "/podgotovit-fotografii/")
    expect(page).to_have_url(origin + "/szhat-foto/")
    page.goto(origin + "/podgotovit-dokumenty/")
    expect(page).to_have_url(origin + "/foto-v-pdf/")
    context.close()


def main():
    handler = partial(Quiet, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")
        check_saved_picker(browser, origin)
        check_save_and_continue(browser, origin)
        check_group(browser, origin)
        check_pdf_transfer_status(browser, origin)
        check_locale_and_redirects(browser, origin)
        browser.close()
    print("files shelf: ok")


if __name__ == "__main__":
    main()

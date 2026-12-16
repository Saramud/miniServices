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
    assert "Обрезать фото" in item.inner_text()
    expect(page.locator(".files-item__actions .icon-button")).to_have_count(3)
    item_id = item.get_attribute("data-id")
    item.locator(".rename-file").click()
    field.fill("Отмена")
    field.press("Escape")
    expect(page.locator("#filesDialog")).to_be_visible()
    expect(item.locator("strong")).to_have_text(name)
    item.locator(".rename-file").click()
    field.fill("Фото 2026")
    page.locator(".rename-dialog [type=submit]").click()
    expect(item.locator("strong")).to_have_text("Фото 2026.png")
    page.reload()
    open_files(page)
    expect(item).to_have_attribute("data-id", item_id)
    with page.expect_download() as saved:
        item.get_by_role("button", name="Скачать Фото 2026.png").click()
    assert saved.value.suggested_filename == "Фото 2026.png"
    assert Path(saved.value.path()).read_bytes() == original

    # A saved image travels into another tool without a download.
    item.locator(".files-open__summary").click()
    target = item.locator(".files-target", has_text="Фото в PDF")
    expect(target).to_be_visible()
    target.click()
    expect(page).to_have_url(origin + "/foto-v-pdf/")
    expect(page.locator("body")).to_have_attribute("data-has-file", "true")
    expect(page.locator(".queue-item").first).to_have_attribute("title", "Фото 2026.png")
    expect(page.locator("#filesDialog")).to_be_hidden()

    # Single-item delete can be undone from the toast.
    open_files(page)
    page.locator(".files-item__actions .icon-button--danger").first.click()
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
    group = page.locator(".files-group")
    expect(group).to_be_visible()
    expect(group.locator(".files-group__text strong")).to_have_text("2 файла")
    group.locator(".files-group__summary").click()
    expect(group.locator(".files-item")).to_have_count(2)
    group.locator(".rename-file").last.click()
    fields.fill("Гамма")
    fields.press("Enter")
    expect(group.locator(".files-item strong").last).to_have_text("Гамма" + extensions[1])
    assert page.evaluate("document.querySelector('#filesList').scrollWidth <= document.querySelector('#filesList').clientWidth")

    page.once("dialog", lambda dialog: dialog.accept())
    group.locator(".files-group__actions .button").click()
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
    item.locator(".files-open__summary").click()
    item.locator(".files-target", has_text="Подписать PDF").click()
    expect(page).to_have_url(origin + "/podpisat-pdf/")

    open_files(page)
    item = page.locator(".files-item").first
    item.locator(".files-open__summary").click()
    item.locator(".files-target", has_text="Сжать PDF").click()
    expect(page).to_have_url(origin + "/szhat-pdf/")
    expect(page.locator("#fileStatus")).to_be_visible()
    expect(page.locator("#fileStatus")).to_contain_text("merge-a.pdf")
    context.close()

def check_locale_and_redirects(browser, origin):
    context = browser.new_context(locale="en-US", viewport={"width": 1100, "height": 850})
    page = context.new_page()
    page.set_default_timeout(15000)
    page.goto(origin + "/en/crop-image/")
    expect(page.locator(".files-button")).to_have_attribute("aria-label", "Files")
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
    page.get_by_role("button", name="Rename Portrait.png").click()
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
        check_save_and_continue(browser, origin)
        check_group(browser, origin)
        check_pdf_transfer_status(browser, origin)
        check_locale_and_redirects(browser, origin)
        browser.close()
    print("files shelf: ok")


if __name__ == "__main__":
    main()

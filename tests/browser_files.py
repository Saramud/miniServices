"""Files shelf: save, persist across reload, open in another tool, remove."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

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
    assert name.endswith(".png"), name
    assert "Обрезать фото" in item.inner_text()
    expect(page.locator(".files-item__actions .icon-button")).to_have_count(2)

    # A saved image travels into another tool without a download.
    item.locator(".files-open__summary").click()
    target = item.locator(".files-target", has_text="Фото в PDF")
    expect(target).to_be_visible()
    target.click()
    expect(page).to_have_url(origin + "/foto-v-pdf/")
    expect(page.locator("body")).to_have_attribute("data-has-file", "true")
    expect(page.locator(".queue-item").first).to_have_attribute("title", "photo-1000x500.png")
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
    context = browser.new_context(locale="ru-RU", viewport={"width": 1280, "height": 950})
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
    page.locator(".save-to-files").click()
    expect(page.locator(".files-button__count")).to_have_text("2")
    open_files(page)
    group = page.locator(".files-group")
    expect(group).to_be_visible()
    expect(group.locator(".files-group__text strong")).to_have_text("2 файла")
    group.locator(".files-group__summary").click()
    expect(group.locator(".files-item")).to_have_count(2)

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

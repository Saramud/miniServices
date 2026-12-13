"""Stage 2 checks: simplified simple tools keep one action and no empty result shell."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
FIX = ROOT / "tests" / "fixtures"

CASES = [
    {
        "name": "merge",
        "route": "/obedinit-pdf/",
        "files": [FIX / "merge-a.pdf", FIX / "merge-b.pdf"],
        "build": "#mergeBtn",
        "wait": "result",
        "download": "#downloadBtn",
        "build_hidden_after": True,
    },
    {
        "name": "compress-photos",
        "route": "/szhat-foto/",
        "files": [FIX / "photo-1000x500.png", FIX / "photo-with-metadata.png"],
        "build": "#compressBtn",
        "wait": "batch",
        "download": "#zipBtn",
    },
    {
        "name": "convert",
        "route": "/konverter-izobrazheniy/",
        "files": [FIX / "photo-1000x500.png"],
        "build": "#convertBtn",
        "wait": "result",
        "download": "#downloadBtn",
    },
    {
        "name": "exif",
        "route": "/udalit-exif/",
        "files": [FIX / "photo-with-metadata.png"],
        "build": "#cleanBtn",
        "wait": "result",
        "download": "#downloadBtn",
    },
    {
        "name": "compress-pdf",
        "route": "/szhat-pdf/",
        "files": [FIX / "merge-a.pdf"],
        "build": "#compressBtn",
        "wait": "result",
        "download": "#downloadBtn",
    },
    {
        "name": "pdf-jpg",
        "route": "/pdf-v-jpg/",
        "files": [FIX / "merge-a.pdf"],
        "build": "#renderBtn",
        "wait": "result",
        "download": "#downloadBtn",
    },
    {
        "name": "heic",
        "route": "/heic-v-jpg/",
        "files": [FIX / "media" / "landscape.heic"],
        "build": "#convertBtn",
        "wait": "result",
        "download": "#downloadBtn",
    },
]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def result_visible(page, case):
    if case["wait"] == "batch":
        return page.evaluate("document.body.dataset.compressionResults === 'true'")
    body = page.locator("#resultBody")
    return body.count() == 1 and body.is_visible()


def wait_result(page, case, timeout=60000):
    if case["wait"] == "batch":
        page.wait_for_function("document.body.dataset.compressionResults === 'true'", timeout=timeout)
    else:
        expect(page.locator("#resultBody")).to_be_visible(timeout=timeout)


def check_desktop(browser, origin):
    for case in CASES:
        page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 900})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + case["route"])
        expect(page.locator("body")).to_have_class("tool-page simple-tool")
        assert page.locator(".result-panel:visible").count() == 0, case["name"]

        page.locator("#fileInput").set_input_files([str(path) for path in case["files"]])
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        if case["name"] == "compress-pdf":
            expect(page.locator("#fileStatus")).to_be_visible()
            expect(page.locator("#fileStatus")).to_contain_text("Открыт PDF")
            expect(page.locator("#fileStatus")).to_contain_text("merge-a.pdf")
        assert not result_visible(page, case), f"{case['name']}: result before the action"
        expect(page.locator(case["build"])).to_be_enabled()

        page.locator(case["build"]).click()
        wait_result(page, case)
        expect(page.locator(case["download"])).to_be_visible()
        expect(page.locator(".save-to-files")).to_be_visible()
        if case["name"] == "merge":
            with page.expect_download(timeout=30000) as download:
                page.locator(case["download"]).click()
            assert Path(download.value.path()).read_bytes()[:4] == b"%PDF", "merge download"
        if case.get("build_hidden_after"):
            expect(page.locator(case["build"])).to_be_hidden()
        else:
            assert page.locator(case["build"]).evaluate(
                "el => el.classList.contains('button--ghost')"
            ), case["name"]
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), case["name"]
        assert not errors, (case["name"], errors)
        page.close()


def check_converter_fields(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 900})
    page.goto(origin + "/konverter-izobrazheniy/")
    page.locator("#fileInput").set_input_files(str(FIX / "photo-1000x500.png"))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#fieldQuality")).to_be_visible()
    page.locator('input[name="format"][value="png"]').check()
    expect(page.locator("#fieldQuality")).to_be_hidden()
    page.locator('input[name="format"][value="jpeg"]').check()
    expect(page.locator("#fieldQuality")).to_be_visible()
    page.close()


def check_mobile(browser, origin):
    for case in CASES:
        page = browser.new_page(locale='ru-RU', viewport={"width": 320, "height": 720}, has_touch=True)
        page.goto(origin + case["route"])
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), case["name"]
        page.locator("#fileInput").set_input_files([str(path) for path in case["files"]])
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), case["name"]
        page.close()


def check_start_over(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 900})
    page.goto(origin + "/szhat-foto/")
    page.locator("#fileInput").set_input_files([str(FIX / "photo-1000x500.png")])
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    page.locator("#compressBtn").click()
    page.wait_for_function("document.body.dataset.compressionResults === 'true'", timeout=60000)
    page.locator("#startOver").click()
    expect(page.locator("#photoPicker, .file-pick").first).to_be_visible()
    assert page.evaluate("document.body.dataset.compressionResults === 'false'")
    assert page.locator(".queue-item").count() == 0
    page.close()


def main():
    handler = partial(Quiet, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")
        check_desktop(browser, origin)
        check_converter_fields(browser, origin)
        check_mobile(browser, origin)
        check_start_over(browser, origin)
        browser.close()
    print("simple tools stage 2: ok")


if __name__ == "__main__":
    main()

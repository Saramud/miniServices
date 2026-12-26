"""Stage 2 checks: simplified simple tools keep one action and no empty result shell."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
import threading
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from pypdf import PdfReader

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
        page.locator(".rename-file").click()
        extension = page.locator(".rename-dialog .result-name__ext").last.inner_text()
        page.locator(".rename-dialog input").last.fill("Версия 2")
        page.locator(".rename-dialog [type=submit]").click()
        with page.expect_download(timeout=30000) as download:
            page.locator(case["download"]).click()
        assert download.value.suggested_filename == "Версия 2" + extension, case["name"]
        if case["name"] == "merge":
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
    levels = page.locator('[data-setting="quality"] button')
    expect(levels.nth(1)).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#quality")).to_be_hidden()
    levels.first.click()
    expect(page.locator("#quality")).to_have_value("65")
    page.locator("#convertBtn").click()
    expect(page.locator("#downloadBtn")).to_be_visible()
    levels.last.click()
    expect(page.locator("#quality")).to_have_value("98")
    expect(page.locator("#downloadBtn")).to_be_hidden()
    page.locator("#fieldQuality summary").click()
    page.locator("#quality").fill("77")
    expect(page.locator('[data-setting="quality"] [aria-pressed="true"]')).to_have_count(0)
    expect(page.locator("#fieldQuality summary")).to_contain_text("77")
    page.locator('input[name="format"][value="png"]').check()
    expect(page.locator("#fieldQuality")).to_be_hidden()
    page.locator('input[name="format"][value="jpeg"]').check()
    expect(page.locator("#fieldQuality")).to_be_visible()
    page.close()


def check_photo_quality(browser, origin):
    page = browser.new_page(locale="ru-RU", viewport={"width": 320, "height": 740})
    page.goto(origin + "/szhat-foto/")
    page.locator("#fileInput").set_input_files(FIX / "vision" / "grace-hopper.jpg")
    page.locator('[data-setting="compressionMethod"] button[value="quality"]').click()
    expect(page.locator("#photoLimit")).to_be_hidden()
    expect(page.locator("#quality")).to_be_hidden()
    page.locator('[data-setting="quality"] button[value="65"]').click()
    expect(page.locator("#quality")).to_have_value("65")
    page.locator("#compressionAdvanced summary").click()
    page.locator("#quality").press("ArrowRight")
    expect(page.locator("#quality")).to_have_value("66")
    expect(page.locator("#compressionSummary")).to_contain_text("66")
    page.locator("#compressionAdvanced summary").click()
    page.locator("#compressBtn").click()
    with page.expect_download() as download:
        page.locator("#downloadPhotoBtn").click()
    original = FIX / "vision" / "grace-hopper.jpg"
    with Image.open(download.value.path()) as result, Image.open(original) as source:
        assert result.format == "JPEG"
        assert result.size == source.size
        assert download.value.path().stat().st_size < original.stat().st_size
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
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


def download_result(page):
    with page.expect_download() as download:
        page.locator("#downloadBtn").click()
    return download.value.path()


def check_resize_and_split(browser, origin):
    page = browser.new_page(viewport={"width": 320, "height": 740}, has_touch=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/en/resize-image/")
    page.locator("#fileInput").set_input_files(FIX / "photo-1000x500.png")
    side = page.locator("#longSide")
    resize = page.locator("#resizeBtn")
    expect(side).to_be_hidden()
    page.locator("details.advanced summary").click()
    side.fill("63")
    expect(resize).to_be_disabled()
    expect(page.locator("#longSideError")).to_be_visible()
    for limit, size in [("400", (400, 200)), ("1200", (1000, 500))]:
        side.fill(limit)
        expect(page.locator("#downloadBtn")).to_be_hidden()
        resize.click()
        with Image.open(download_result(page)) as image:
            image.load()
            assert image.size == size, image.size
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    page.goto(origin + "/en/split-pdf/")
    page.locator("#fileInput").set_input_files(FIX / "vision" / "mixed.pdf")
    split = page.locator("#splitBtn")
    split.click()
    with ZipFile(download_result(page)) as archive:
        assert len(archive.namelist()) == len(set(archive.namelist())) == 3
        for name in archive.namelist():
            assert len(PdfReader(BytesIO(archive.read(name))).pages) == 1
    page.locator('input[name="splitMode"][value="ranges"]').check()
    expect(page.locator("#resultBody")).to_be_hidden()
    for invalid in ["2-1", "1-2,2-3", "4"]:
        page.locator("#ranges").fill(invalid)
        expect(split).to_be_disabled()
    page.locator("#ranges").fill("1-2")
    split.click()
    pdf = PdfReader(download_result(page))
    assert len(pdf.pages) == 2
    assert "Text layer first 12345" in pdf.pages[0].extract_text()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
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


def check_merge_layout(browser, origin):
    page = browser.new_page(locale="ru-RU", viewport={"width": 1280, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/obedinit-pdf/")
    expect(page.locator("#startOver")).to_be_hidden()
    expect(page.locator(".merge-action-bar")).to_be_hidden()
    page.locator("#fileInput").set_input_files([str(FIX / "merge-a.pdf"), str(FIX / "merge-b.pdf")])
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#startOver")).to_be_hidden()
    page.locator("#mergeBtn").click()
    expect(page.locator("#resultBody")).to_be_visible(timeout=60000)
    download = page.locator("#downloadBtn")
    expect(download).to_be_visible()
    assert page.locator(".merge-action-bar").evaluate("el => getComputedStyle(el).position") == "sticky"
    box = download.bounding_box()
    assert box["y"] + box["height"] <= 900, box
    expect(page.locator("#mergeBarSummary")).to_contain_text("страниц")
    expect(page.locator(".save-to-files")).to_be_visible()
    expect(page.locator("#startOver")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(50)
    rect = download.bounding_box()
    assert rect["y"] + rect["height"] <= 900, rect
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
    page.close()

    mobile = browser.new_page(locale="en-US", viewport={"width": 390, "height": 844}, has_touch=True)
    errors = []
    mobile.on("pageerror", lambda error: errors.append(str(error)))
    mobile.goto(origin + "/en/merge-pdf/")
    mobile.locator("#fileInput").set_input_files([str(FIX / "merge-a.pdf"), str(FIX / "merge-b.pdf")])
    mobile.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(mobile.locator("#startOver")).to_be_hidden()
    mobile.locator("#mergeBtn").click()
    expect(mobile.locator("#resultBody")).to_be_visible(timeout=60000)
    download = mobile.locator("#downloadBtn")
    expect(download).to_be_visible()
    box = download.bounding_box()
    assert box["y"] + box["height"] <= 844, box
    assert box["height"] >= 48, box
    expect(mobile.locator("#mergeBarSummary")).to_contain_text("page")
    expect(mobile.locator(".save-to-files")).to_be_visible()
    expect(mobile.locator("#startOver")).to_be_visible()
    for width, height in [(320, 740), (360, 800), (390, 844)]:
        mobile.set_viewport_size({"width": width, "height": height})
        mobile.wait_for_timeout(50)
        assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, height)
        rect = download.bounding_box()
        assert rect["y"] + rect["height"] <= height, (width, height, rect)
    mobile.set_viewport_size({"width": 390, "height": 844})
    mobile.locator("#startOver").click()
    assert mobile.evaluate("document.body.dataset.hasFile === 'false'")
    assert mobile.evaluate("document.body.dataset.pdfResult === 'false'")
    expect(mobile.locator("#resultBody")).to_be_hidden()
    expect(mobile.locator(".merge-action-bar")).to_be_hidden()
    expect(mobile.locator("#downloadBtn")).to_be_hidden()
    expect(mobile.locator("#startOver")).to_be_hidden()
    assert mobile.locator(".queue-item").count() == 0
    mobile.locator("#fileInput").set_input_files([str(FIX / "merge-a.pdf"), str(FIX / "merge-b.pdf")])
    mobile.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(mobile.locator("#mergeBtn")).to_be_enabled()
    assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
    mobile.close()


def main():
    handler = partial(Quiet, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")
        check_desktop(browser, origin)
        check_converter_fields(browser, origin)
        check_photo_quality(browser, origin)
        check_mobile(browser, origin)
        check_resize_and_split(browser, origin)
        check_start_over(browser, origin)
        check_merge_layout(browser, origin)
        browser.close()
    print("simple tools stage 2: ok")


if __name__ == "__main__":
    main()

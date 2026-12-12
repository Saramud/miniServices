"""Stage 3 checks: poster printing and crop editor keep one decision surface."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
PHOTO = ROOT / "tests" / "fixtures" / "photo-1000x500.png"
VTT = ROOT / "tests" / "fixtures" / "stage3" / "sample.vtt"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def visible(page, selector):
    locator = page.locator(selector)
    return locator.count() == 1 and locator.is_visible()


def check_poster(browser, origin):
    page = browser.new_page(viewport={"width": 1280, "height": 950}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/pechat-na-a4/")

    expect(page.locator("body")).to_have_class("tool-page poster-tool")
    assert not visible(page, ".preview-panel"), "empty preview must be hidden"
    assert not visible(page, ".poster-result"), "empty result must be hidden"
    assert not visible(page, "#widthCm"), "print settings must be hidden before a file"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    page.locator("#fileInput").set_input_files(str(PHOTO))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator(".preview-panel")).to_be_visible()
    expect(page.locator(".poster-result")).to_be_visible()
    expect(page.locator("#widthCm")).to_be_visible()
    expect(page.locator("#fieldPaper")).to_be_visible()
    assert page.locator("#fieldPaper").evaluate("el => !el.closest('details.advanced')"), (
        "paper size must stay in the main settings"
    )
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert "6" in page.locator("#sheetCount").text_content()

    page.locator("#widthCm").fill("30")
    page.locator("#widthCm").press("Enter")
    page.wait_for_timeout(300)
    assert page.locator("#sheetCount").text_content().strip() != "6", "sheet count must update"

    page.locator('input[name="paper"][value="a3"]').check()
    page.wait_for_timeout(300)
    expect(page.locator("#fieldPaper input[value='a3']")).to_be_checked()

    page.locator("details.advanced summary").click()
    expect(page.locator("#marginMm")).to_be_visible()
    expect(page.locator("#overlapMm")).to_be_visible()
    assert page.locator("#downloadBtn").is_visible()

    with page.expect_download(timeout=60000) as download:
        page.locator("#downloadBtn").click()
    path = download.value.path()
    assert path and Path(path).read_bytes()[:4] == b"%PDF", "poster must download a PDF"
    page.wait_for_function("document.body.dataset.toolState === 'success'")
    expect(page.locator("#continueMerge")).to_be_visible()

    page.locator("#removeImage").click()
    page.wait_for_function("document.body.dataset.hasFile === 'false'")
    assert not visible(page, ".preview-panel")
    assert not visible(page, ".poster-result")
    assert not errors, errors
    page.close()

    page = browser.new_page(viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/print-image-on-multiple-pages/")
    page.locator("#fileInput").set_input_files(str(PHOTO))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#widthLabel")).to_have_text("Image width")
    expect(page.locator("#fieldPaper")).to_be_visible()
    expect(page.locator("#downloadBtn")).to_contain_text("Download PDF")
    page.close()


def check_crop(browser, origin):
    page = browser.new_page(viewport={"width": 1280, "height": 950}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/obrezat-foto/")

    expect(page.locator("body")).to_have_class("tool-page crop-tool")
    assert not visible(page, ".crop-editor"), "editor must be hidden before a file"
    assert not visible(page, "#clearAll"), "clear must be hidden before a file"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    page.locator("#fileInput").set_input_files(str(PHOTO))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator(".crop-editor")).to_be_visible()
    expect(page.locator("#cropCanvas")).to_be_visible()
    expect(page.locator("#clearAll")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert "1000 × 500" in page.locator("#sourceInfo").text_content()

    page.locator("#rotateRight").click()
    expect(page.locator("#sourceInfo")).to_contain_text("500 × 1000")
    page.locator("#aspect").select_option("1")
    page.wait_for_timeout(200)
    assert page.locator("#cropW").input_value() == page.locator("#cropH").input_value()
    assert page.locator("#cropW").input_value() == "500"

    page.locator("#cropBtn").click()
    expect(page.locator("#resultBody")).to_be_visible(timeout=60000)
    expect(page.locator("#downloadBtn")).to_be_visible()
    expect(page.locator("#downloadBtn")).to_have_class("button button--primary download-button")
    expect(page.locator("#cropBtn")).to_be_hidden()
    expect(page.locator("#continueResize")).to_be_visible()
    assert "500 × 500" in page.locator("#resultMeta").text_content()

    with page.expect_download(timeout=30000) as download:
        page.locator("#downloadBtn").click()
    assert Path(download.value.path()).read_bytes()[:4] == b"\x89PNG", "crop must download a PNG"

    page.locator("#clearAll").click()
    page.wait_for_function("document.body.dataset.hasFile === 'false'")
    assert not visible(page, ".crop-editor")
    assert not visible(page, "#clearAll")
    assert not errors, errors
    page.close()

    page = browser.new_page(viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/crop-image/")
    page.locator("#fileInput").set_input_files(str(PHOTO))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#cropBtn")).to_have_text("Crop photo")
    expect(page.locator("#clearAll")).to_contain_text("Clear")
    page.close()


def check_subtitles(browser, origin):
    page = browser.new_page(viewport={"width": 1280, "height": 950}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/sinhronizaciya-subtitrov/")

    expect(page.locator("body")).to_have_class("tool-page subtitle-tool")
    assert not visible(page, ".result-panel"), "empty subtitle result must be hidden"
    assert not visible(page, "#shiftSeconds"), "shift controls must be hidden before a file"

    page.locator("#fileInput").set_input_files(str(VTT))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator(".result-panel")).to_be_visible()
    expect(page.locator("#selectedSubtitleName")).to_have_text("sample.vtt")
    expect(page.locator("#clearAll")).to_contain_text("Очистить")
    expect(page.locator("#tableBody li")).to_have_count(3)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    page.locator("#shiftSeconds").fill("2")
    page.wait_for_timeout(300)
    expect(page.locator("#tableBody li").first).to_contain_text("00:00:03.234")
    expect(page.locator("#downloadBtn")).to_be_enabled()

    page.locator("#timingAdvanced summary").click()
    expect(page.locator("#twoPointWrap")).to_be_visible()
    assert page.locator("#shiftWrap").is_hidden()
    page.locator("#targetA").fill("00:00:00.500")
    page.wait_for_timeout(300)
    expect(page.locator("#downloadBtn")).to_be_enabled()

    page.locator('details.advanced:has(#fieldExport) summary').click()
    page.locator('input[name="exportFormat"][value="srt"]').check()
    page.wait_for_timeout(200)
    with page.expect_download(timeout=30000) as download:
        page.locator("#downloadBtn").click()
    body = Path(download.value.path()).read_text(encoding="utf-8")
    assert "-->" in body and "WEBVTT" not in body, "SRT export expected"

    page.locator("#clearAll").click()
    page.wait_for_function("document.body.dataset.hasFile === 'false'")
    assert not visible(page, ".result-panel")
    assert not visible(page, "#shiftSeconds")
    assert not errors, errors
    page.close()

    page = browser.new_page(viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/subtitle-sync/")
    page.locator("#fileInput").set_input_files(str(VTT))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#clearAll")).to_contain_text("Clear")
    expect(page.locator("#downloadBtn")).to_contain_text("Download VTT")
    page.close()


def check_mobile(browser, origin):
    for route in ["/pechat-na-a4/", "/en/print-image-on-multiple-pages/", "/obrezat-foto/", "/en/crop-image/"]:
        page = browser.new_page(viewport={"width": 320, "height": 740}, has_touch=True)
        page.goto(origin + route)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.locator("#fileInput").set_input_files(str(PHOTO))
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        if "pechat" in route or "print" in route:
            expect(page.locator("#downloadBtn")).to_be_visible()
        else:
            expect(page.locator("#cropBtn")).to_be_visible()
        page.close()

    for route in ["/sinhronizaciya-subtitrov/", "/en/subtitle-sync/"]:
        page = browser.new_page(viewport={"width": 320, "height": 740}, has_touch=True)
        page.goto(origin + route)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.locator("#fileInput").set_input_files(str(VTT))
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        expect(page.locator("#downloadBtn")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.close()


def main():
    handler = partial(Quiet, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")
        check_poster(browser, origin)
        check_crop(browser, origin)
        check_subtitles(browser, origin)
        check_mobile(browser, origin)
        browser.close()
    print("stage 3 poster, crop and subtitles: ok")


if __name__ == "__main__":
    main()

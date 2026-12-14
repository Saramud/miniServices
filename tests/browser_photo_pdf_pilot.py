"""End-to-end checks for the simplified photos-to-PDF pilot."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
FIXTURES = ROOT / "tests" / "fixtures"
PHOTOS = [
    str(FIXTURES / "photo-1000x500.png"),
    str(FIXTURES / "photo-with-metadata.png"),
    str(FIXTURES / "photo-1000x500.png"),
]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def check(site, origin):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 900})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        requests = []
        page.on("request", lambda request: requests.append(request.url))

        page.goto(origin + "/foto-v-pdf/")
        expect(page.locator("#photoResult")).to_be_hidden()
        expect(page.locator("#photoEditor")).to_be_hidden()
        expect(page.locator("#buildBtn")).to_be_hidden()
        expect(page.locator(".result-panel")).to_have_count(0)
        expect(page.locator("#fileInput")).to_have_count(1)

        page.locator("#fileInput").set_input_files(PHOTOS)
        expect(page.locator(".queue-item")).to_have_count(3)
        expect(page.locator("#buildBtn")).to_be_enabled()
        expect(page.locator(".photo-add")).to_have_count(1)
        expect(page.locator("#fileStatus")).to_have_text("")

        ids = page.eval_on_selector_all(".queue-item", "els => els.map(el => el.dataset.id)")
        page.locator('.queue-item[data-id="' + ids[0] + '"] button[data-action="down"]').click()
        reordered = page.eval_on_selector_all(".queue-item", "els => els.map(el => el.dataset.id)")
        assert reordered[:2] == [ids[1], ids[0]], reordered

        first = page.locator(".queue-item").first
        first.locator('button[data-action="rotate"]').click()
        assert "rotate(90deg)" in first.locator("img").get_attribute("style")

        page.locator(".queue-item").nth(2).locator('button[data-action="remove"]').click()
        expect(page.locator(".queue-item")).to_have_count(2)
        page.locator("#fileInput").set_input_files(PHOTOS[:1])
        expect(page.locator(".queue-item")).to_have_count(3)

        page.locator(".site-nav a.key").click()
        expect(page.locator(".catalog-grid")).to_be_visible()
        page.go_back()
        expect(page.locator("#photoEditor")).to_be_visible()
        expect(page.locator(".queue-item")).to_have_count(3)

        page.select_option("#weightSelect", "limit")
        expect(page.locator("#limitWrap")).to_be_visible()
        page.fill("#weightLimit", "0.001")
        page.locator("#buildBtn").click()
        expect(page.locator("#pdfError")).to_be_visible()
        expect(page.locator("#photoResult")).to_be_hidden()
        expect(page.locator(".queue-item")).to_have_count(3)

        page.select_option("#weightSelect", "none")
        page.select_option("#paperSelect", "a3")
        page.locator("#buildBtn").click()
        expect(page.locator("#buildProgress")).to_be_visible()
        expect(page.locator("#buildStage")).to_contain_text("PDF")
        expect(page.locator("#photoResult")).to_be_visible(timeout=30000)
        expect(page.locator("#resultFile")).to_contain_text(".pdf")
        expect(page.locator("#resultMeta")).to_contain_text("3")
        expect(page.locator("#photoEditor")).to_be_hidden()
        expect(page.locator("#downloadBtn")).to_be_visible()
        for link in ["#continueCompress", "#continueSign", "#continueMerge"]:
            expect(page.locator(link)).to_be_visible()
        with page.expect_download() as downloaded:
            page.locator("#downloadBtn").click()
        assert downloaded.value.suggested_filename == "foto-v-pdf-3.pdf"

        page.locator("#editResult").click()
        expect(page.locator("#photoEditor")).to_be_visible()
        expect(page.locator("#photoResult")).to_be_hidden()
        expect(page.locator("#buildBtn")).to_have_text("Собрать заново")

        page.goto(origin + "/en/photos-to-pdf/")
        page.locator("#fileInput").set_input_files(PHOTOS[:2])
        expect(page.locator(".queue-item")).to_have_count(2)
        page.locator("#buildBtn").click()
        expect(page.locator("#photoResult")).to_be_visible(timeout=30000)
        expect(page.locator("#resultTitle")).to_have_text("Done!")
        with page.expect_download() as downloaded:
            page.locator("#downloadBtn").click()
        assert downloaded.value.suggested_filename == "photos-to-pdf-2.pdf"

        page.locator("#editResult").click()
        page.evaluate("""() => {
          document.querySelector('#buildBtn').click();
          setTimeout(() => document.querySelector('#cancelBuild').click(), 0);
        }""")
        expect(page.locator("#buildProgress")).to_be_hidden()
        expect(page.locator("#fileStatus")).to_contain_text("cancelled")
        expect(page.locator(".queue-item")).to_have_count(2)

        page.locator("#clearAll").click()
        expect(page.locator("#photoEditor")).to_be_hidden()
        expect(page.locator("#photoPicker")).to_be_visible()

        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert all(url.startswith(origin) or url.startswith("data:") for url in requests), requests

        mobile = browser.new_page(locale='ru-RU', viewport={"width": 320, "height": 720}, has_touch=True)
        mobile.goto(origin + "/foto-v-pdf/")
        expect(mobile.locator("#fileInput")).to_have_count(1)
        assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
        mobile.locator("#fileInput").set_input_files(PHOTOS)
        expect(mobile.locator(".queue-item")).to_have_count(3)
        controls = mobile.locator(".photo-tile__actions button")
        expect(controls).to_have_count(12)
        assert controls.evaluate_all(
            "buttons => buttons.every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44)"
        )
        assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
        mobile.locator("#buildBtn").click()
        expect(mobile.locator("#photoResult")).to_be_visible(timeout=30000)
        assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
        expect(mobile.locator("#downloadBtn")).to_be_visible()
        save = mobile.locator("#photoResult .save-to-files")
        expect(save).to_be_visible()
        download_box = mobile.locator("#downloadBtn").bounding_box()
        assert save.bounding_box()["y"] >= download_box["y"] + download_box["height"] + 8
        expect(mobile.locator(".photo-result__storage")).to_be_visible()
        mobile.close()

        assert not errors, errors
        browser.close()


def main():
    handler = partial(QuietHandler, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        check(DIST, f"http://127.0.0.1:{server.server_port}")
    print("photos-to-PDF pilot: ok")


if __name__ == "__main__":
    main()

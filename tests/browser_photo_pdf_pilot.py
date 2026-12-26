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
FIVE_PHOTOS = [
    str(FIXTURES / "photo-1000x500.png"),
    str(FIXTURES / "photo-with-metadata.png"),
    str(FIXTURES / "stage3" / "skewed.png"),
    str(FIXTURES / "stage3" / "flat.png"),
    str(FIXTURES / "vision" / "product.png"),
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

        page.locator('[data-setting="weightSelect"] button[value="limit"]').click()
        expect(page.locator("#limitWrap")).to_be_visible()
        page.fill("#weightLimit", "0.001")
        page.locator("#buildBtn").click()
        expect(page.locator("#pdfError")).to_be_visible()
        expect(page.locator("#photoResult")).to_be_hidden()
        expect(page.locator(".queue-item")).to_have_count(3)

        page.locator('[data-setting="weightSelect"] button[value="none"]').click()
        page.locator('[data-setting="paperSelect"] button[value="a3"]').click()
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

        # Five photos on a phone: the sticky action bar stays in the first
        # screen, the queue has no nested scroll and collapses to four tiles
        # with an explicit expand toggle.
        five = browser.new_page(locale="ru-RU", viewport={"width": 390, "height": 844}, has_touch=True)
        five.goto(origin + "/foto-v-pdf/")
        five.locator("#fileInput").set_input_files(FIVE_PHOTOS)
        expect(five.locator(".queue-item")).to_have_count(5)
        expect(five.locator(".queue-item:visible")).to_have_count(4)
        expect(five.locator("#photoBarSummary")).to_contain_text("5 фото")
        expect(five.locator("#photoBarSummary")).to_contain_text("A4")
        expect(five.locator("#photoBarSummary")).to_contain_text("Без лимита")
        expect(five.locator("#buildBtn")).to_be_visible()
        box = five.locator("#buildBtn").bounding_box()
        assert box["y"] + box["height"] <= 844, box
        queue_metrics = five.eval_on_selector(
            "#queue",
            """el => ({
              scrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight,
              overflowY: getComputedStyle(el).overflowY,
            })""",
        )
        assert queue_metrics["scrollHeight"] <= queue_metrics["clientHeight"] + 1, queue_metrics
        assert queue_metrics["overflowY"] not in ("auto", "scroll"), queue_metrics
        toggle = five.locator("#queueExpand")
        expect(toggle).to_be_visible()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        expect(toggle).to_have_text("Показать все 5 фото")
        toggle.click()
        expect(toggle).to_have_attribute("aria-expanded", "true")
        expect(toggle).to_have_text("Свернуть")
        expect(five.locator(".queue-item:visible")).to_have_count(5)
        toggle.click()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        expect(five.locator(".queue-item:visible")).to_have_count(4)
        five.locator('[data-setting="weightSelect"] button[value="preset"]').click()
        expect(five.locator("#photoBarSummary")).to_contain_text("До 2 МБ")
        five.locator('[data-setting="weightSelect"] button[value="none"]').click()
        expect(five.locator("#photoBarSummary")).to_contain_text("Без лимита")
        for width, height in [(320, 740), (360, 800), (390, 844), (1440, 900)]:
            five.set_viewport_size({"width": width, "height": height})
            five.wait_for_timeout(50)
            assert five.evaluate("document.documentElement.scrollWidth <= innerWidth"), (width, height)
            rect = five.locator("#buildBtn").bounding_box()
            assert rect["y"] + rect["height"] <= height, (width, height, rect)
        five.close()

        # Mixed JPG/PNG + HEIC: HEIC is routed through an inline preflight
        # conversion without losing the other photos or their order.
        heic_page = browser.new_page(locale="ru-RU", viewport={"width": 390, "height": 844}, has_touch=True)
        heic_errors = []
        heic_page.on("pageerror", lambda error: heic_errors.append(str(error)))
        heic_page.goto(origin + "/foto-v-pdf/")
        mixed = [PHOTOS[0], str(FIXTURES / "media" / "landscape.heic"), PHOTOS[1]]
        heic_page.locator("#fileInput").set_input_files(mixed)
        expect(heic_page.locator(".queue-item")).to_have_count(3)
        titles = heic_page.eval_on_selector_all(
            ".queue-item", "els => els.map(el => el.title)"
        )
        assert titles == ["photo-1000x500.png", "landscape.heic", "photo-with-metadata.png"], titles
        expect(heic_page.locator(".photo-tile__badge")).to_have_count(1)
        expect(heic_page.locator(".photo-tile__badge")).to_have_text("HEIC")
        expect(heic_page.locator("#heicPrep")).to_be_visible()
        expect(heic_page.locator("#heicPrepTitle")).to_have_text("1 фото нужно подготовить")
        expect(heic_page.locator("#heicPrepFile")).to_contain_text("landscape.heic")
        expect(heic_page.locator("#convertHeicBtn")).to_be_visible()
        expect(heic_page.locator("#removeHeicBtn")).to_be_visible()
        expect(heic_page.locator("#buildBtn")).to_be_hidden()
        expect(heic_page.locator('[data-setting="weightSelect"]')).to_be_visible()
        assert heic_page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        heic_page.locator('[data-setting="weightSelect"] button[value="preset"]').click()
        heic_page.locator("#convertHeicBtn").click()
        expect(heic_page.locator("#heicPrep")).to_be_hidden(timeout=30000)
        expect(heic_page.locator(".queue-item")).to_have_count(3)
        converted_titles = heic_page.eval_on_selector_all(
            ".queue-item", "els => els.map(el => el.title)"
        )
        assert converted_titles == ["photo-1000x500.png", "landscape.jpg", "photo-with-metadata.png"], converted_titles
        expect(heic_page.locator(".photo-tile__badge")).to_have_count(0)
        expect(heic_page.locator("#buildBtn")).to_be_visible()
        expect(heic_page.locator("#buildBtn")).to_be_enabled()
        expect(heic_page.locator("#weightSelect")).to_have_value("preset")
        expect(heic_page.locator("#fileStatus")).to_contain_text("подготовлены")
        assert heic_page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        heic_page.locator("#buildBtn").click()
        expect(heic_page.locator("#photoResult")).to_be_visible(timeout=30000)
        expect(heic_page.locator("#resultMeta")).to_contain_text("3")
        expect(heic_page.locator("#downloadBtn")).to_be_visible()

        # A broken HEIC keeps the other selected photos and offers recovery.
        broken_heic = {
            "name": "broken.heic",
            "mimeType": "image/heic",
            "buffer": bytes.fromhex("00000018667479706865696300000000686569636d696631"),
        }
        heic_page.goto(origin + "/foto-v-pdf/")
        png_a = {
            "name": "first.png",
            "mimeType": "image/png",
            "buffer": (FIXTURES / "photo-1000x500.png").read_bytes(),
        }
        png_b = {
            "name": "second.png",
            "mimeType": "image/png",
            "buffer": (FIXTURES / "photo-with-metadata.png").read_bytes(),
        }
        heic_page.locator("#fileInput").set_input_files([png_a, broken_heic, png_b])
        expect(heic_page.locator(".queue-item")).to_have_count(3)
        expect(heic_page.locator("#heicPrep")).to_be_visible()
        heic_page.locator("#convertHeicBtn").click()
        recovery = heic_page.locator("#heicRecovery")
        expect(recovery).to_be_visible(timeout=30000)
        expect(recovery).to_contain_text("broken.heic")
        expect(heic_page.locator("#heicRecoveryNote")).to_contain_text("Остальные 2 фото сохранены")
        expect(heic_page.locator(".queue-item")).to_have_count(2)
        expect(heic_page.locator(".photo-tile__badge")).to_have_count(0)
        expect(heic_page.locator("#buildBtn")).to_be_visible()
        expect(heic_page.locator("#buildBtn")).to_be_enabled()
        expect(heic_page.locator("#chooseAnotherPhoto")).to_be_visible()
        expect(heic_page.locator("#tryHeicConverter")).to_be_visible()
        assert heic_page.locator("#tryHeicConverter").get_attribute("href") == "../heic-v-jpg/"
        assert heic_page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        heic_page.locator("#tryHeicConverter").click()
        expect(heic_page).to_have_url(origin + "/heic-v-jpg/")
        expect(heic_page.locator(".queue-item")).to_have_count(1)
        expect(heic_page.locator(".queue-item")).to_contain_text("broken.heic")
        assert not heic_errors, heic_errors
        heic_page.close()

        en_mobile = browser.new_page(locale="en-US", viewport={"width": 320, "height": 720}, has_touch=True)
        en_mobile.goto(origin + "/en/photos-to-pdf/")
        en_mobile.locator("#fileInput").set_input_files(mixed)
        expect(en_mobile.locator(".queue-item")).to_have_count(3)
        expect(en_mobile.locator("#heicPrep")).to_be_visible()
        expect(en_mobile.locator("#heicPrepTitle")).to_have_text("1 photo needs preparation")
        expect(en_mobile.locator("#heicPrepText")).to_have_text(
            "HEIC needs to be converted before creating the PDF."
        )
        expect(en_mobile.locator("#convertHeicBtn")).to_have_text("Convert and continue")
        expect(en_mobile.locator("#removeHeicBtn")).to_have_text("Remove this photo")
        expect(en_mobile.locator("#buildBtn")).to_be_hidden()
        assert en_mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
        en_mobile.locator("#convertHeicBtn").click()
        expect(en_mobile.locator("#heicPrep")).to_be_hidden(timeout=30000)
        expect(en_mobile.locator(".queue-item")).to_have_count(3)
        expect(en_mobile.locator("#buildBtn")).to_be_visible()
        expect(en_mobile.locator("#fileStatus")).to_contain_text("ready")
        assert en_mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
        en_mobile.close()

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

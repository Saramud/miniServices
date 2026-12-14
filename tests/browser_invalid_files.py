"""Invalid first selections, mixed batches and recovery in both locales."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from browser_ai import QuietHandler

FIX = Path(__file__).parent / "fixtures"
PHOTO = FIX / "photo-1000x500.png"


def check(page, origin, english):
    def select(ru, en, extension, mime, message, selector="#fileErrors"):
        route = "en/" + en if english else ru
        page.goto(f"{origin}/{route}/")
        invalid = {"name": "broken." + extension, "mimeType": mime, "buffer": b"corrupted"}
        page.locator("#fileInput").set_input_files(invalid)
        alert = page.locator(selector)
        expect(alert).to_be_visible()
        expect(alert).to_contain_text(message)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        return alert, invalid

    picker = page.locator("#fileInput")
    for ru, en, action in [
        ("foto-v-pdf", "photos-to-pdf", "#buildBtn"),
        ("skaner-dokumentov", "document-scanner", "#startBtn"),
    ]:
        alert, invalid = select(ru, en, "png", "image/png", "broken.png")
        expect(page.locator(action)).to_be_disabled()
        good = {"name": PHOTO.name, "mimeType": "image/png", "buffer": PHOTO.read_bytes()}
        picker.set_input_files([good, {**invalid, "name": "skipped.png"}])
        expect(page.locator(action)).to_be_enabled()
        expect(alert).to_be_visible()
        expect(alert).to_contain_text("skipped.png")
        expect(alert).not_to_contain_text("broken.png")
        page.locator("#clearAll").click()
        expect(alert).to_be_hidden()
        picker.set_input_files(PHOTO)
        expect(page.locator(action)).to_be_enabled()
        expect(alert).to_be_hidden()

    alert, _ = select("pdf-v-tekst", "pdf-to-text", "pdf", "application/pdf", "PDF", "#processStatus")
    expect(alert).not_to_contain_text("JPEG")
    picker.set_input_files(FIX / "merge-a.pdf")
    expect(page.locator("#startBtn")).to_be_enabled()
    expect(alert).to_be_empty()

    alert, _ = select("heic-v-jpg", "heic-to-jpg", "heic", "image/heic", "HEIC/HEIF")
    picker.set_input_files(FIX / "media" / "landscape.heic")
    expect(page.locator("#convertBtn")).to_be_enabled()
    expect(alert).to_be_hidden()

    alert, _ = select("obedinit-pdf", "merge-pdf", "pdf", "application/pdf", "broken.pdf")
    expect(page.locator("#fileStatus")).to_be_empty()
    picker.set_input_files([FIX / "merge-a.pdf", FIX / "merge-b.pdf"])
    expect(page.locator("#mergeBtn")).to_be_enabled()
    expect(alert).to_be_hidden()


def main():
    channel = os.environ.get("MINISERVICES_BROWSER", "chrome")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory="dist")) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            browser = (getattr(pw, channel).launch() if channel in ("firefox", "webkit")
                       else pw.chromium.launch(channel=channel))
            errors = []
            for locale in ("ru-RU", "en-US"):
                page = browser.new_page(locale=locale, viewport={"width": 320, "height": 760})
                page.on("pageerror", lambda error: errors.append(str(error)))
                check(page, f"http://127.0.0.1:{server.server_port}", locale == "en-US")
                page.close()
            assert not errors, errors
            browser.close()
            print(f"PASS {channel}: invalid files and recovery in RU/EN")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()

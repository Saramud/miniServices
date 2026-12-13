"""Exercise the staged Pages project site in an installed Chrome browser."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading
from urllib.parse import urlsplit
from xml.etree import ElementTree
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

FIXTURES = Path(__file__).parent / "fixtures"


def check_release(root):
    site = root / "miniServices"
    subprocess.run([
        "node", "scripts/stage-release.js", "https://example.test",
        "--base-path", "/miniServices", "--out", str(site),
    ], check=True)
    handler = partial(SimpleHTTPRequestHandler, directory=str(root))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")
        page = browser.new_page(locale='ru-RU', viewport={"width": 320, "height": 760}, has_touch=True)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: errors.append(response.url) if response.status >= 400 else None)

        def replace_if_asked():
            button = page.locator(".handoff-dialog button", has_text="Replace files")
            try:
                button.first.wait_for(state="visible", timeout=2000)
                button.first.click()
            except Exception:
                pass
        sitemap = page.request.get(origin + "/miniServices/sitemap.xml")
        assert sitemap.ok
        robots = page.request.get(origin + "/miniServices/robots.txt")
        assert robots.ok and "https://example.test/miniServices/sitemap.xml" in robots.text()
        for loc in ElementTree.fromstring(sitemap.body()).findall(".//{*}loc"):
            assert page.goto(origin + urlsplit(loc.text).path).ok
            assert page.locator('link[rel="canonical"]').get_attribute("href") == loc.text
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), loc.text
            if page.locator("#fileInput").count():
                page.locator(".device-size summary").tap()
                assert page.locator(".device-size p").is_visible()

        page.goto(origin + "/miniServices/")
        page.keyboard.press("Tab")
        assert page.locator(".skip-link").evaluate("link => link.matches(':focus-visible')")
        page.keyboard.press("Enter")
        assert page.evaluate("document.activeElement.id === 'main'")

        # Local task search and category filter, without a reload.
        page.locator("#catalogSearch").fill("склеить")
        page.wait_for_function(
            "document.querySelectorAll('.catalog-card:not([hidden])').length === 1"
        )
        assert page.locator('a.catalog-card[href="./obedinit-pdf/"]').is_visible()
        page.locator("#catalogSearchClear").click()
        page.locator('.catalog-filters [data-category="pdf"]').click()
        page.wait_for_function(
            "document.querySelectorAll('.catalog-card:not([hidden])').length === 11"
        )
        page.locator('.catalog-filters [data-category="all"]').click()
        page.wait_for_function(
            "document.querySelectorAll('.catalog-card:not([hidden])').length === 29"
        )
        assert page.locator(".scenario-card").count() == 3
        assert page.locator("#catalogScenarios").is_visible()

        privacy = page.locator('.footer-info a[href="./about/"]')
        privacy.focus()
        page.keyboard.press("Enter")
        page.wait_for_url("**/miniServices/about/")
        page.wait_for_function("document.activeElement.matches('main h1')")
        # popstate fires after location changes, while the outgoing head is
        # still present. Its ../favicon.svg must not escape the project path.
        page.evaluate("""() => window.addEventListener('popstate', () => {
          window.__backIconUrl = document.querySelector('link[rel="icon"]').href;
        }, {once: true})""")
        page.go_back()
        page.wait_for_function("document.activeElement.matches('.footer-info a')")
        assert page.evaluate("window.__backIconUrl") == origin + "/miniServices/favicon.svg"

        page.locator('a.catalog-card[href="./szhat-foto/"]').tap()
        page.locator("#fileInput").set_input_files({
            "name": "broken.jpg", "mimeType": "image/jpeg", "buffer": b"not a photo",
        })
        page.locator("#fileErrors li").wait_for()
        page.locator("#fileInput").set_input_files([
            str(FIXTURES / "photo-1000x500.png"),
            str(FIXTURES / "photo-with-metadata.png"),
            str(FIXTURES / "photo-1000x500.png"),
        ])
        page.locator("#compressBtn:enabled").wait_for()
        page.locator("#compressBtn").press("Enter")
        page.wait_for_function("document.body.dataset.toolState === 'success'")
        with page.expect_download() as result:
            page.locator("#zipBtn").press("Enter")
        with ZipFile(result.value.path()) as archive:
            assert len(archive.namelist()) == 3

        # The ready photos move to the PDF tool without a download.
        page.locator("#continuePdf").tap()
        page.wait_for_url("**/miniServices/foto-v-pdf/")
        page.wait_for_function(
            "document.querySelectorAll('.queue-item').length === 3"
        )
        # PDF merge -> organize -> split -> ZIP, all without leaving the tab.
        page.goto(origin + "/miniServices/en/merge-pdf/")
        page.locator("#fileInput").set_input_files([
            str(FIXTURES / "merge-a.pdf"), str(FIXTURES / "merge-b.pdf"),
        ])
        page.locator("#mergeBtn").click()
        page.locator("#continueOrganize").click()
        page.wait_for_url("**/miniServices/en/organize-pdf/")
        page.locator(".pdf-page input[type=checkbox]").first.check()
        page.locator("#rotateBtn").click()
        page.locator("#exportBtn").click()
        page.locator("#continueSplit").click()
        page.wait_for_url("**/miniServices/en/split-pdf/")
        page.locator("#splitBtn").click()
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        with ZipFile(result.value.path()) as archive:
            names = archive.namelist()
            assert len(names) == 2, names
            assert all(name.endswith(".pdf") for name in names), names
            assert all(archive.getinfo(name).file_size > 100 for name in names)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

        # Convert a PNG to JPG, hand it to resize and apply the 800 px preset.
        page.goto(origin + "/miniServices/en/image-converter/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "photo-1000x500.png"))
        page.locator("#convertBtn").click()
        page.locator("#continueResize").wait_for(state="visible")
        page.locator("#continueResize").click()
        page.wait_for_url("**/miniServices/en/resize-image/")
        page.locator(".queue-item").first.wait_for()
        page.locator('[data-resize-preset="800"]').click()
        page.locator("#resizeBtn").click()
        page.locator("#downloadBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        assert "-800x400" in result.value.suggested_filename
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

        # Render a PDF page to a real JPG through PDF.js.
        page.goto(origin + "/miniServices/en/pdf-to-jpg/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "merge-a.pdf"))
        page.locator("#renderBtn").click()
        page.locator("#downloadBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        assert result.value.suggested_filename.endswith(".jpg")
        assert Path(result.value.path()).stat().st_size > 100

        # Structural PDF compression must still produce a valid download.
        page.goto(origin + "/miniServices/en/compress-pdf/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "merge-a.pdf"))
        page.locator("#compressBtn").click()
        page.locator("#downloadBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        assert result.value.suggested_filename.endswith("-compressed.pdf")

        # Draw a signature, place it on the rendered page and save a copy.
        page.goto(origin + "/miniServices/en/sign-pdf/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "merge-a.pdf"))
        page.wait_for_function(
            "document.querySelector('#pageCanvas').width > 0 && document.body.dataset.hasFile === 'true'"
        )
        page.locator("#signPad").wait_for(state="visible")
        pad = page.locator("#signPad").bounding_box()
        page.mouse.move(pad["x"] + 30, pad["y"] + pad["height"] / 2)
        page.mouse.down()
        page.mouse.move(pad["x"] + 160, pad["y"] + pad["height"] / 2 - 25, steps=8)
        page.mouse.move(pad["x"] + 260, pad["y"] + pad["height"] / 2 + 20, steps=8)
        page.mouse.up()
        page.locator("#pageCanvas").scroll_into_view_if_needed()
        page.wait_for_timeout(200)
        stage = page.locator("#pageCanvas").bounding_box()
        page.mouse.click(stage["x"] + stage["width"] / 2, stage["y"] + stage["height"] / 2)
        page.locator("#saveBtn").click()
        page.locator("#downloadBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        assert result.value.suggested_filename.endswith("-signed.pdf")

        # Crop precisely in pixels, rotate, download and hand off to resize.
        page.goto(origin + "/miniServices/en/crop-image/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "photo-1000x500.png"))
        page.wait_for_function(
            "document.querySelector('#cropCanvas').width > 0 && document.body.dataset.hasFile === 'true'"
        )
        page.locator("#rotateRight").click()
        for field, value in [("#cropX", "10"), ("#cropY", "20"), ("#cropW", "200"), ("#cropH", "300")]:
            page.locator(field).fill(value)
            page.locator(field).press("Enter")
        page.locator("#cropBtn").click()
        page.locator("#downloadBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        cropped = Path(result.value.path()).read_bytes()
        assert cropped.startswith(b"\x89PNG\r\n\x1a\n")
        width = int.from_bytes(cropped[16:20], "big")
        height = int.from_bytes(cropped[20:24], "big")
        assert (width, height) == (200, 300), (width, height)
        assert "200x300" in result.value.suggested_filename
        page.locator("#continueResize").click()
        page.wait_for_url("**/miniServices/en/resize-image/")
        page.locator(".queue-item").first.wait_for()

        # Strip a real PNG text/GPS chunk and verify the downloaded bytes.
        page.goto(origin + "/miniServices/en/remove-exif/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "photo-with-metadata.png"))
        page.locator("#cleanBtn").click()
        page.locator("#downloadBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#downloadBtn").click()
        cleaned = Path(result.value.path()).read_bytes()
        assert cleaned.startswith(b"\x89PNG\r\n\x1a\n")
        assert b"GPS" not in cleaned and b"Author" not in cleaned

        # A ready result must survive more than eight client-side visits.
        page.goto(origin + "/miniServices/en/batch-image-compressor/")
        page.locator("#fileInput").set_input_files([
            str(FIXTURES / "photo-1000x500.png"),
            str(FIXTURES / "photo-with-metadata.png"),
            str(FIXTURES / "photo-1000x500.png"),
        ])
        page.locator("#compressBtn:enabled").wait_for()
        page.locator("#compressBtn").click()
        page.wait_for_function("document.body.dataset.toolState === 'success'")
        page.locator('.site-nav a.key').click()
        page.wait_for_url("**/miniServices/en/")
        page.evaluate("""async () => {
          const jobs = await import('../shared/jobs.js');
          jobs.startJob({tool: 'video-convert', route: '/miniServices/en/video-converter/'});
        }""")
        for href in [
            "./print-image-on-multiple-pages/", "./photos-to-pdf/", "./image-converter/",
            "./resize-image/", "./crop-image/", "./merge-pdf/", "./split-pdf/",
            "./organize-pdf/", "./video-converter/",
        ]:
            page.locator(f'a.catalog-card[href="{href}"]').click()
            slug = href.removeprefix("./").removesuffix("/")
            page.wait_for_url(f"**/miniServices/en/{slug}/")
            page.locator('.site-nav a.key').click()
            page.wait_for_url("**/miniServices/en/")
        page.locator('a.catalog-card[href="./batch-image-compressor/"]').click()
        page.wait_for_url("**/miniServices/en/batch-image-compressor/")
        page.locator("#zipBtn").wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#zipBtn").click()
        with ZipFile(result.value.path()) as archive:
            assert len(archive.namelist()) == 3
        page.evaluate("""async () => {
          const jobs = await import('/miniServices/shared/jobs.js');
          jobs.clearJob();
        }""")

        # Guided photo scenario: complete crop, test back cancel/confirm,
        # skip optional steps and finish with the current compression result.
        page.goto(origin + "/miniServices/en/prepare-photos/")
        page.locator("#fileInput").set_input_files(str(FIXTURES / "photo-1000x500.png"))
        page.wait_for_function("!document.querySelector('#startBtn').disabled")
        page.locator("#startBtn").click()
        page.wait_for_url("**/miniServices/en/crop-image/")
        page.wait_for_function("document.querySelector('#cropCanvas').width > 0")
        page.locator("#cropW").fill("200")
        page.locator("#cropW").press("Enter")
        page.locator("#cropH").fill("200")
        page.locator("#cropH").press("Enter")
        page.locator("#cropBtn").click()
        page.locator("#scenarioBarContinue").wait_for(state="visible")
        page.locator("#scenarioBarContinue").click()
        page.wait_for_url("**/miniServices/en/resize-image/")
        page.wait_for_selector(".scenario-bar")

        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#scenarioBarBack").click()
        page.wait_for_timeout(300)
        assert "/en/resize-image/" in page.url
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#scenarioBarBack").click()
        page.wait_for_url("**/miniServices/en/crop-image/")
        replace_if_asked()
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/resize-image/")
        replace_if_asked()
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/image-converter/")
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/remove-exif/")
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/batch-image-compressor/")
        page.wait_for_selector(".scenario-bar")
        page.locator("#compressionAdvanced summary").click()
        page.locator('input[name="format"][value="jpeg"]').check()
        page.locator('[data-photo-preset="custom"]').click()
        page.locator("#limitMb").fill("0.05")
        page.locator("#limitMb").press("Enter")
        page.locator("#compressBtn").click()
        page.locator("#scenarioBarContinue").wait_for(state="visible")
        page.locator("#scenarioBarFinish").click()
        page.wait_for_url("**/miniServices/en/prepare-photos/")
        page.locator("#summaryList .small-download").first.wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#summaryList .small-download").first.click()
        finished = Path(result.value.path()).read_bytes()
        assert finished.startswith(b"\xff\xd8\xff")
        assert len(finished) < (FIXTURES / "photo-1000x500.png").stat().st_size

        # Guided document scenario: mixed input is rejected, PDFs merge and
        # optional organize/compress/sign steps are skipped to a final PDF.
        page.goto(origin + "/miniServices/en/prepare-documents/")
        page.locator("#fileInput").set_input_files([
            str(FIXTURES / "photo-1000x500.png"), str(FIXTURES / "merge-a.pdf"),
        ])
        page.locator("#fileErrors li").wait_for()
        assert "not a mix" in page.locator("#fileErrors").inner_text().lower()
        page.locator("#fileInput").set_input_files([
            str(FIXTURES / "merge-a.pdf"), str(FIXTURES / "merge-b.pdf"),
        ])
        page.wait_for_function("!document.querySelector('#startBtn').disabled")
        page.locator("#startBtn").click()
        page.wait_for_url("**/miniServices/en/merge-pdf/")
        page.wait_for_selector(".queue-item")
        page.locator("#mergeBtn").click()
        page.locator("#scenarioBarContinue").wait_for(state="visible")
        page.locator("#scenarioBarContinue").click()
        page.wait_for_url("**/miniServices/en/organize-pdf/")
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/compress-pdf/")
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/sign-pdf/")
        page.wait_for_selector(".scenario-bar")
        page.locator("#scenarioBarSkip").click()
        page.wait_for_url("**/miniServices/en/prepare-documents/")
        page.locator("#summaryList .small-download").first.wait_for(state="visible")
        with page.expect_download() as result:
            page.locator("#summaryList .small-download").first.click()
        assert Path(result.value.path()).read_bytes().startswith(b"%PDF-")

        page.goto(origin + "/miniServices/")
        page.locator('a.catalog-card[href="./sinhronizaciya-subtitrov/"]').tap()
        page.locator("#fileInput").set_input_files({
            "name": "sample.srt",
            "mimeType": "application/x-subrip",
            "buffer": (
                "\ufeff1\r\n00:00:00,500 --> 00:00:03,000\r\nHello\r\n\r\n"
                "2\r\n00:00:03,200 --> 00:00:06,400\r\nSecond cue\r\n"
            ).encode("utf-8"),
        })
        with page.expect_download() as result:
            page.locator("#downloadBtn").tap()
        assert "-->" in result.value.path().read_text(encoding="utf-8-sig")

        # A background task gets a link only while its destination is another page.
        page.evaluate("""async () => {
          const jobs = await import('../shared/jobs.js');
          jobs.startJob({tool: 'video-convert', route: '/miniServices/konvertirovat-video/'});
        }""")
        page.locator("a.job-badge").tap()
        page.wait_for_url("**/konvertirovat-video/")
        page.locator(".job-badge").wait_for(state="detached")
        page.locator("#guide summary").tap()
        page.locator('a[href="./vendor/NOTICE.txt"]').tap()
        page.wait_for_url("**/vendor/NOTICE.txt")
        assert page.evaluate("document.contentType") == "text/plain"
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="mini-browser-") as directory:
        check_release(Path(directory))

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

from playwright.sync_api import sync_playwright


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
        page = browser.new_page(viewport={"width": 320, "height": 760}, has_touch=True)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: errors.append(response.url) if response.status >= 400 else None)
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
        page.locator('a.catalog-card[href="./sinhronizaciya-subtitrov/"]').tap()
        page.locator("#exampleBtn").tap()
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

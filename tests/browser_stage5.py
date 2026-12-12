"""Stage 5: whole-product checks after the UX simplification.

Verifies every RU/EN page at 320 CSS px and desktop, localization and
metadata encoding, empty-state hygiene, the result-panel rule, the AI paste
disclosure and the video tools' preview/clear states.
"""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
SHOTS = ROOT / "design-plans" / "ux-stage5" / "after"
FIXTURES = ROOT / "tests" / "fixtures"


def routes():
    found = []
    for page in DIST.rglob("index.html"):
        route = "/" + page.relative_to(DIST).as_posix()[: -len("index.html")]
        found.append(route)
    return sorted(set(found))


VISIBLE_VIDEO_JS = """() => [...document.querySelectorAll('video,audio')]
  .filter((el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.display !== 'none' && s.visibility !== 'hidden';
  })
  .map((el) => ({ id: el.id, src: el.getAttribute('src'), hasSrc: Boolean(el.currentSrc || el.src) }))"""

CYRILLIC_JS = r"""() => {
  const out = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walk.nextNode())) {
    const text = node.textContent.trim();
    if (!text || !/[\u0400-\u04FF]/.test(text)) continue;
    const el = node.parentElement;
    if (!el || el.closest('[lang="ru"], .lang-switch, script, style, [hidden], [data-tags]')) continue;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || s.display === 'none' || s.visibility === 'hidden') continue;
    out.push(text.slice(0, 80));
  }
  return out;
}"""


def contrast_js():
    return """() => {
      const parse = (c) => {
        const m = c.match(/rgba?\\(([^)]+)\\)/);
        if (!m) return null;
        const p = m[1].split(',').map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const lum = ({ r, g, b }) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (a, b) => {
        const x = lum(a), y = lum(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      };
      const box = document.getElementById('dropTitle');
      if (!box) return null;
      const s = getComputedStyle(box);
      const fg = parse(s.color);
      const bg = parse(s.backgroundColor);
      if (!fg || !bg || bg.a === 0) return { color: s.color, background: s.backgroundColor, ratio: null };
      return { color: s.color, background: s.backgroundColor, ratio: ratio(fg, bg) };
    }"""


def check_page(page, route, mobile):
    assert page.locator('h1').count() >= 1, route
    visible_h1 = page.locator('h1:visible').count()
    assert visible_h1 == 1, (route, visible_h1)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), route

    # No empty preview media before a file is selected.
    if page.evaluate("document.body.dataset.hasFile") != "true":
        media = page.evaluate(VISIBLE_VIDEO_JS)
        assert not media, (route, media)
        assert not page.locator('#clearAll:visible').count(), route

    # The primary drop label must stay readable on the accent surface.
    colors = page.evaluate(contrast_js())
    if colors and colors["ratio"] is not None:
        assert colors["ratio"] >= 4.5, (route, colors)

    html = page.content()
    for marker in ("вЂ", "В©", "\ufffd"):
        assert marker not in html, (route, marker)

    if route.startswith("/en/"):
        assert not page.evaluate(CYRILLIC_JS), (route, page.evaluate(CYRILLIC_JS))

    if mobile:
        assert page.evaluate(
            "() => [...document.querySelectorAll('main a, main button')]"
            ".every((el) => el.getBoundingClientRect().right <= innerWidth + 1)"
        ), route


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    handler = partial(SimpleHTTPRequestHandler, directory=str(DIST))
    all_routes = routes()
    assert len(all_routes) == 66, len(all_routes)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")

        errors = []
        context = browser.new_context(viewport={"width": 320, "height": 740}, has_touch=True, locale="ru-RU")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: errors.append(f"{response.status} {response.url}") if response.status >= 400 else None)
        for route in all_routes:
            page.goto(origin + route)
            page.wait_for_timeout(120)
            check_page(page, route, mobile=True)
        print(f"PASS: {len(all_routes)} RU/EN routes at 320px, one H1 and no overflow")

        desktop = browser.new_context(viewport={"width": 1280, "height": 900}, locale="ru-RU")
        wide = desktop.new_page()
        wide.on("pageerror", lambda error: errors.append(str(error)))
        for route in all_routes:
            wide.goto(origin + route)
            wide.wait_for_timeout(120)
            check_page(wide, route, mobile=False)
        print("PASS: every route at desktop width")

        # Empty video tools stay clean, then reveal the preview and Clear.
        page.goto(origin + "/en/video-to-gif/")
        expect(page.locator("#sourceVideo")).to_be_hidden()
        expect(page.locator("#clearAll")).to_be_hidden()
        page.locator("#fileInput").set_input_files(str(FIXTURES / "media" / "with-audio.mp4"))
        expect(page.locator("#sourceVideo")).to_be_visible()
        expect(page.locator("#clearAll")).to_be_visible()
        assert page.locator("#sourceVideo").get_attribute("src")
        assert page.evaluate(contrast_js())["ratio"] is None  # transparent on the white panel after selection
        page.screenshot(path=str(SHOTS / "video-tool-loaded-mobile.png"), full_page=True)
        print("PASS: video preview and Clear appear only after a file is selected")

        # AI paste is a closed disclosure, and source search appears only with text.
        page.goto(origin + "/en/translate-pdf/")
        expect(page.locator("#pasteText")).not_to_have_attribute("open", "")
        expect(page.locator("#documentText")).to_be_hidden()
        expect(page.locator(".ai-source-search")).to_be_hidden()
        page.locator("#pasteText > summary").click()
        page.locator("#documentText").fill("A short document for translation.")
        expect(page.locator(".ai-source-search")).to_be_visible()
        assert page.locator(".ai-source-search input").evaluate("el => el.getBoundingClientRect().width") > 250
        page.screenshot(path=str(SHOTS / "ai-paste-open-mobile.png"), full_page=True)
        print("PASS: AI paste disclosure and source search")

        # Result shells do not appear before they contain a result.
        for route, fixture in (
            ("/pdf-v-tekst/", FIXTURES / "merge-a.pdf"),
            ("/razdelit-pdf/", FIXTURES / "merge-a.pdf"),
        ):
            page.goto(origin + route)
            page.locator("#fileInput").set_input_files(str(fixture))
            page.wait_for_timeout(500)
            assert not page.locator(".result-panel:visible").count(), route
        print("PASS: no empty result panels before output")

        # A long Russian language suggestion must fit at 320px without ellipsis.
        page.goto(origin + "/en/photos-to-pdf/")
        suggestion = page.locator("#langSuggestion")
        expect(suggestion).to_be_visible()
        assert suggestion.locator(".lang-suggestion__text").count() == 0
        assert page.locator(".lang-suggestion__action").evaluate(
            "el => el.scrollWidth <= el.clientWidth + 1"
        )
        page.screenshot(path=str(SHOTS / "language-suggestion-320.png"), full_page=True)
        print("PASS: compact language suggestion fits at 320px")

        # Catalog smoke: count, synonym search, category counts and empty state.
        page.goto(origin + "/")
        expect(page.locator(".catalog-card")).to_have_count(29)
        page.locator("#catalogSearch").fill("распечатать")
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
        expect(page.locator('a.catalog-card[href="./pechat-na-a4/"]')).to_be_visible()
        page.locator("#catalogSearch").fill("нет такого инструмента xyz")
        expect(page.locator("#catalogEmpty")).to_be_visible()
        page.locator("#catalogReset").click()
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")
        page.locator('.catalog-filters [data-category="video"]').click()
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 4")
        print("PASS: catalog search, empty state and category counts")

        context.close()
        desktop.close()
        browser.close()
        assert not errors, errors[:10]
        print("PASS: no uncaught errors or failed responses")


if __name__ == "__main__":
    main()

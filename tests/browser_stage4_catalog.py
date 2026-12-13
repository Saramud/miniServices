"""Stage 4 checks: the catalog is compact, searchable and scenario links are quiet."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

CASES = [
    {
        "route": "/",
        "lang": "ru",
        "privacy": "Файлы обрабатываются на вашем устройстве.",
        "query": "объединить",
        "query_href": "./obedinit-pdf/",
        "synonym": "сжать фотографии",
        "synonym_href": "./szhat-foto/",
        "scenarios": 3,
    },
    {
        "route": "/en/",
        "lang": "en",
        "privacy": "Files are processed on your device.",
        "query": "merge",
        "query_href": "./merge-pdf/",
        "synonym": "recognize",
        "synonym_href": "./image-to-text/",
        "scenarios": 3,
    },
]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def check_desktop(browser, origin, case):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + case["route"])

    expect(page.locator("h1")).to_be_visible()
    assert page.locator(".catalog-card").count() == 29, case["lang"]
    assert page.locator(".catalog-card:visible").count() == 29, case["lang"]

    # Returning from a tool marks exactly that card.
    tool_url = origin + case["query_href"].replace("./", case["route"])
    page.goto(tool_url)
    page.goto(origin + case["route"])
    recent = page.locator(".catalog-card.is-recent")
    expect(recent).to_have_count(1)
    assert recent.get_attribute("href") == case["query_href"], case["lang"]
    label = page.locator(".catalog-card__recent-label").inner_text()
    assert label == ("Последний открытый инструмент" if case["lang"] == "ru" else "Last opened tool")

    grid = page.locator(".catalog-grid").bounding_box()
    scenarios = page.locator("#catalogScenarios").bounding_box()
    assert grid and grid["y"] < 950, f"{case['lang']}: tools must start above the fold"
    assert scenarios and scenarios["y"] > grid["y"] + grid["height"], case["lang"]

    assert page.locator(".catalog-card__chevron").count() == 0, "decorative chevrons must be gone"
    assert page.locator(".scenario-card__steps").count() == 0, "technical chains must be gone"
    body_text = page.locator("body").inner_text()
    assert body_text.count(case["privacy"]) == 1, case["lang"]
    assert "→" not in page.locator("#catalogScenarios").inner_text(), case["lang"]

    heights = page.eval_on_selector_all(
        ".catalog-card", "cards => cards.map(card => card.getBoundingClientRect().height)"
    )
    assert max(heights) <= 170, f"{case['lang']}: cards are too tall: {max(heights)}"
    columns = page.eval_on_selector(
        ".catalog-grid", "grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length"
    )
    assert columns == 4, f"{case['lang']}: expected four compact columns, got {columns}"

    assert page.locator("#catalogAi").get_attribute("open") is None, "planner starts collapsed"
    expect(page.locator(".scenario-card")).to_have_count(case["scenarios"])

    # Task search still works and hides everything that is not a result.
    page.locator("#catalogSearch").fill(case["query"])
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
    assert page.locator(f'a.catalog-card[href="{case["query_href"]}"]').is_visible()
    assert page.locator("#catalogScenarios").is_hidden(), "scenarios must yield to search"
    assert page.locator("#catalogAi").is_hidden(), "planner must yield to search"
    expect(page.locator("#catalogSearchClear")).to_be_visible()
    page.locator("#catalogSearchClear").click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")

    # Synonyms from the old labels still resolve after shortening the cards.
    page.locator("#catalogSearch").fill(case["synonym"])
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
    assert page.locator(f'a.catalog-card[href="{case["synonym_href"]}"]').is_visible()
    page.locator("#catalogSearchClear").click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")

    # Category filters keep the same counts as before the redesign.
    page.locator('.catalog-filters [data-category="pdf"]').click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 11")
    assert page.locator("#catalogScenarios").is_hidden()
    page.locator('.catalog-filters [data-category="video"]').click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 4")
    page.locator('.catalog-filters [data-category="all"]').click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")
    assert page.locator("#catalogScenarios").is_visible()

    # Empty results stay local and offer one reset action.
    page.locator("#catalogSearch").fill("нет такого инструмента xyz")
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 0")
    expect(page.locator("#catalogEmpty")).to_be_visible()
    page.locator("#catalogReset").click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")
    expect(page.locator("#catalogEmpty")).to_be_hidden()

    # The experimental planner is still available behind its own disclosure.
    page.locator("#catalogAi > summary").click()
    expect(page.locator("#aiPlanner textarea")).to_be_visible()

    assert not errors, (case["lang"], errors)
    page.close()


def check_mobile(browser, origin, case):
    for width in (390, 320):
        page = browser.new_page(locale='ru-RU', viewport={"width": width, "height": 740}, has_touch=True)
        page.goto(origin + case["route"])
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        expect(page.locator("#catalogSearch")).to_be_visible()
        expect(page.locator(".catalog-card").first).to_be_visible()
        columns = page.eval_on_selector(
            ".catalog-grid", "grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length"
        )
        assert columns == 1, f"{case['lang']} {width}: expected one column, got {columns}"
        page.locator("#catalogSearch").fill(case["query"])
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        page.locator("#catalogSearchClear").click()
        page.locator('.catalog-filters [data-category="text"]').tap()
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 5")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        page.close()


def check_locale_routing(browser, origin):
    # Russian browsers keep the Russian page; every other locale lands on /en/.
    for locale, route, stored in (
        ("en-US", "/en/", "en"),
        ("de-DE", "/en/", "en"),
        ("ru-RU", "/", "ru"),
    ):
        context = browser.new_context(locale=locale, viewport={"width": 1000, "height": 800})
        page = context.new_page()
        page.goto(origin + "/")
        expect(page).to_have_url(origin + route)
        assert page.locator("html").get_attribute("lang") == stored
        assert page.evaluate("localStorage.getItem('miniServices.lang')") == stored
        context.close()

    # An explicit switch is remembered and is not undone by the next visit.
    context = browser.new_context(locale="en-US", viewport={"width": 1000, "height": 800})
    page = context.new_page()
    page.goto(origin + "/")
    expect(page).to_have_url(origin + "/en/")
    page.locator(".lang-switch").click()
    expect(page).to_have_url(origin + "/")
    assert page.evaluate("localStorage.getItem('miniServices.lang')") == "ru"
    page.goto(origin + "/skaner-dokumentov/")
    expect(page).to_have_url(origin + "/skaner-dokumentov/")
    assert page.locator("html").get_attribute("lang") == "ru"
    page.goto(origin + "/en/")
    expect(page).to_have_url(origin + "/en/")
    context.close()


def main():
    handler = partial(Quiet, directory=str(DIST))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
        browser = pw.chromium.launch(channel="chrome")
        for case in CASES:
            check_desktop(browser, origin, case)
            check_mobile(browser, origin, case)
        check_locale_routing(browser, origin)
        browser.close()
    print("stage 4 catalog: ok")


if __name__ == "__main__":
    main()

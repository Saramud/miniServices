"""Stage 4 checks: the catalog is compact, searchable and free of old scenarios."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
PHOTO = ROOT / "tests" / "fixtures" / "photo-1000x500.png"

CASES = [
    {
        "route": "/",
        "lang": "ru",
        "privacy": "Файлы обрабатываются на вашем устройстве.",
        "query": "объединить",
        "query_href": "./obedinit-pdf/",
        "synonym": "сжать фотографии",
        "synonym_href": "./szhat-foto/",
    },
    {
        "route": "/en/",
        "lang": "en",
        "privacy": "Files are processed on your device.",
        "query": "merge",
        "query_href": "./merge-pdf/",
        "synonym": "recognize",
        "synonym_href": "./image-to-text/",
    },
]


PLANNER_MOCK = """
for (const name of ['Translator', 'Summarizer', 'LanguageModel', 'LanguageDetector']) {
  Object.defineProperty(window, name, { configurable: true, value: {
    availability: async () => 'downloadable',
    create: async () => ({ destroy() {} }),
  }});
}
"""

REMOVE_AI_APIS = """
for (const name of ['Translator', 'Summarizer', 'LanguageModel', 'LanguageDetector']) {
  Object.defineProperty(window, name, { configurable: true, value: undefined });
}
"""

UNAVAILABLE_PLANNER = """
Object.defineProperty(window, 'ai', { configurable: true, value: undefined });
for (const name of ['Translator', 'Summarizer', 'LanguageDetector']) {
  Object.defineProperty(window, name, { configurable: true, value: {
    availability: async () => 'downloadable',
    create: async () => ({ destroy() {} }),
  }});
}
Object.defineProperty(window, 'LanguageModel', { configurable: true, value: {
  availability: async () => 'unavailable',
  create: async () => ({ destroy() {} }),
}});
"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def header_state(page):
    return page.evaluate("""() => {
      const inner = document.querySelector('.site-header__inner');
      const items = [...inner.children].filter((el) => {
        if (el.classList.contains('navigation-status')) return false;
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      }).map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, width: r.width, height: r.height };
      });
      const buttons = [...document.querySelectorAll('.site-header .key, .site-header .lang-switch')].map((el) => {
        const r = el.getBoundingClientRect();
        return { width: r.width, height: r.height };
      });
      const fileLabel = document.querySelector('.files-button__label');
      const fileRect = fileLabel ? fileLabel.getBoundingClientRect() : null;
      return {
        items,
        buttons,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
        labelsHidden: [...document.querySelectorAll('.site-header .key__label, .site-header .files-button__label')]
          .every((el) => getComputedStyle(el).display === 'none'),
        filesLabelVisible: Boolean(fileRect) && fileRect.width > 1 && fileRect.height > 1
          && getComputedStyle(fileLabel).display !== 'none',
      };
    }""")


def assert_header_single_row(page, label, mobile):
    state = header_state(page)
    assert state["scrollWidth"] <= state["innerWidth"], (label, state)
    assert state["items"], label
    tops = [item["top"] for item in state["items"]]
    assert max(tops) - min(tops) < 6, (label, state["items"])
    assert all(button["height"] >= 44 for button in state["buttons"]), (label, state["buttons"])
    if mobile:
        assert state["labelsHidden"], (label, "header labels must be hidden on mobile")
        assert not state["filesLabelVisible"], (label, "files label must be hidden on mobile")
    else:
        assert state["filesLabelVisible"], (label, "files label must be visible on desktop")


def check_desktop(browser, origin, case):
    context = browser.new_context(locale='ru-RU', viewport={"width": 1280, "height": 950})
    context.add_init_script(PLANNER_MOCK)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + case["route"])

    expect(page.locator("h1")).to_be_visible()
    assert page.locator(".catalog-card").count() == 29, case["lang"]
    assert page.locator(".catalog-card:visible").count() == 29, case["lang"]

    # Quick task pills are plain links to the five household tasks.
    quick = page.locator(".catalog-quick__list a")
    expect(quick).to_have_count(5)
    expected_quick = (
        ["./foto-v-pdf/", "./szhat-foto/", "./podpisat-pdf/", "./skaner-dokumentov/", "./obedinit-pdf/"]
        if case["lang"] == "ru"
        else ["./photos-to-pdf/", "./batch-image-compressor/", "./sign-pdf/", "./document-scanner/", "./merge-pdf/"]
    )
    assert [quick.nth(i).get_attribute("href") for i in range(5)] == expected_quick, case["lang"]
    for i in range(5):
        expect(quick.nth(i)).to_be_visible()
    assert page.locator(
        ".catalog-quick .catalog-card, .catalog-quick .scenario-card, .catalog-quick .catalog-card__chevron"
    ).count() == 0

    # The customize-list button sits with the filters, not in the heading row.
    assert page.locator(".catalog-toolbar__head #catalogEdit").count() == 0
    assert page.locator(".catalog-toolbar #catalogEdit").count() == 1
    edit_box = page.locator("#catalogEdit").bounding_box()
    assert edit_box and edit_box["height"] >= 44, (case["lang"], edit_box)

    # A tool page keeps labelled header controls on desktop and a visible way back.
    tool_url = origin + case["query_href"].replace("./", case["route"])
    page.goto(tool_url)
    assert_header_single_row(page, f"desktop tool {case['lang']}", mobile=False)
    nav_label = page.locator(".site-header .site-nav .key__label")
    expect(nav_label).to_be_visible()
    expect(nav_label).to_have_text("Все инструменты" if case["lang"] == "ru" else "All tools")
    assert page.locator(".site-header .site-nav a.key").get_attribute("aria-label") == (
        "Все инструменты" if case["lang"] == "ru" else "All tools"
    )
    files_label = page.locator(".files-button .files-button__label")
    expect(files_label).to_be_visible()
    expect(files_label).to_have_text("Мои файлы" if case["lang"] == "ru" else "My files")
    back = page.locator("main .back-to-catalog")
    expect(back).to_be_visible()
    expect(back).to_have_text("← Все инструменты" if case["lang"] == "ru" else "← All tools")
    assert back.get_attribute("href") == "../"

    # Returning from a tool marks exactly that card.
    page.goto(origin + case["route"])
    recent = page.locator(".catalog-card.is-recent")
    expect(recent).to_have_count(1)
    assert recent.get_attribute("href") == case["query_href"], case["lang"]
    label = page.locator(".catalog-card__recent-label").inner_text()
    assert label == ("Последний открытый инструмент" if case["lang"] == "ru" else "Last opened tool")

    grid = page.locator(".catalog-grid").bounding_box()
    assert grid and grid["y"] < 950, f"{case['lang']}: tools must start above the fold"
    expect(page.locator(".files-button")).to_be_visible()
    shelf_label = page.locator(".files-button .files-button__label")
    expect(shelf_label).to_be_visible()
    expect(shelf_label).to_have_text("Мои файлы" if case["lang"] == "ru" else "My files")
    assert page.locator(".files-button use").get_attribute("href").endswith("#icon-archive-box")

    assert page.locator(".catalog-card__chevron").count() == 0, "decorative chevrons must be gone"
    body_text = page.locator("body").inner_text()
    assert body_text.count(case["privacy"]) == 1, case["lang"]

    heights = page.eval_on_selector_all(
        ".catalog-card", "cards => cards.map(card => card.getBoundingClientRect().height)"
    )
    assert max(heights) <= 170, f"{case['lang']}: cards are too tall: {max(heights)}"
    columns = page.eval_on_selector(
        ".catalog-grid", "grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length"
    )
    assert columns == 4, f"{case['lang']}: expected four compact columns, got {columns}"

    assert page.locator("#catalogAi").get_attribute("open") is None, "planner starts collapsed"
    assert page.locator(".scenario-card").count() == 0, "scenario cards must be gone"

    # Task search still works and hides everything that is not a result.
    page.locator("#catalogSearch").fill(case["query"])
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
    assert page.locator(f'a.catalog-card[href="{case["query_href"]}"]').is_visible()
    assert page.locator("#catalogAi").is_hidden(), "planner must yield to search"
    expect(page.locator("#catalogSearchClear")).to_be_visible()
    page.locator("#catalogSearchClear").click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")
    expect(page.locator(".catalog-quick__list a").first).to_be_visible()

    # Synonyms from the old labels still resolve after shortening the cards.
    page.locator("#catalogSearch").fill(case["synonym"])
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
    assert page.locator(f'a.catalog-card[href="{case["synonym_href"]}"]').is_visible()
    page.locator("#catalogSearchClear").click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")

    # Category filters keep the same counts as before the redesign.
    page.locator('.catalog-filters [data-category="pdf"]').click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 11")
    page.locator('.catalog-filters [data-category="video"]').click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 4")
    page.locator('.catalog-filters [data-category="all"]').click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")

    # Hiding a tool is local, reversible and shared by both languages.
    edit = page.locator("#catalogEdit")
    assert edit.get_attribute("aria-pressed") == "false"
    assert edit.inner_text() == ("Настроить список" if case["lang"] == "ru" else "Customize list")
    assert edit.get_attribute("aria-label") == (
        "Настроить список инструментов" if case["lang"] == "ru" else "Customize the tool list"
    )
    actions = page.locator(".catalog-card__eye:visible")
    expect(actions).to_have_count(0)
    edit.click()
    assert edit.get_attribute("aria-pressed") == "true"
    expect(page.locator("#catalogEditHint")).to_be_visible()
    expect(actions).to_have_count(29)
    target = page.locator(f'a.catalog-card[href="{case["query_href"]}"]')
    assert target.get_attribute("role") == "button"
    eye = target.locator(".catalog-card__eye")
    assert eye.locator("use").get_attribute("href").endswith("#icon-eye-off")
    target.click()
    assert target.get_attribute("aria-pressed") == "true"
    assert "is-user-hidden" in target.get_attribute("class")
    assert target.is_visible(), "a hidden tool stays visible while editing"
    expect(actions).to_have_count(29)
    assert eye.locator("use").get_attribute("href").endswith("#icon-eye")
    target.press("Space")
    assert target.get_attribute("aria-pressed") == "false"
    assert eye.locator("use").get_attribute("href").endswith("#icon-eye-off")
    target.click()
    edit.click()
    assert edit.get_attribute("aria-pressed") == "false"
    expect(actions).to_have_count(0)
    expect(target).to_be_hidden()
    assert page.locator(".catalog-card:visible").count() == 28
    assert edit.inner_text() == ("Скрытые: 1" if case["lang"] == "ru" else "Hidden: 1")
    stored = page.evaluate("localStorage.getItem('miniServices.hiddenTools.v1')")
    assert stored == '["merge-pdf"]', stored

    other_route, other_href = (
        ("/en/", "./merge-pdf/") if case["lang"] == "ru" else ("/", "./obedinit-pdf/")
    )
    page.goto(origin + other_route)
    expect(page.locator(f'a.catalog-card[href="{other_href}"]')).to_be_hidden()
    page.goto(origin + case["route"])

    # The choice survives a reload and is restored from the same edit mode.
    page.reload()
    expect(page.locator(f'a.catalog-card[href="{case["query_href"]}"]')).to_be_hidden()
    assert page.locator("#catalogEdit").inner_text() == ("Скрытые: 1" if case["lang"] == "ru" else "Hidden: 1")
    # Even a filtered search opens the entire list, including hidden tools.
    page.locator('.catalog-filters [data-category="video"]').click()
    page.locator("#catalogSearch").fill(case["query"])
    expect(page.locator("#catalogEmpty")).to_be_visible()
    edit.click()
    expect(actions).to_have_count(29)
    expect(page.locator("#catalogSearch")).to_have_value("")
    expect(page.locator(f'a.catalog-card[href="{case["query_href"]}"]')).to_be_visible()
    page.locator(f'a.catalog-card[href="{case["query_href"]}"]').click()
    page.keyboard.press("Escape")
    expect(page.locator("#catalogSearch")).to_have_value(case["query"])
    expect(page.locator('.catalog-filters [data-category="video"]')).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#catalogEmpty")).to_be_visible()
    page.locator("#catalogSearchClear").click()
    page.locator('.catalog-filters [data-category="all"]').click()
    expect(page.locator(f'a.catalog-card[href="{case["query_href"]}"]')).to_be_visible()
    assert page.locator(".catalog-card:visible").count() == 29
    assert page.locator("#catalogEdit").inner_text() == ("Настроить список" if case["lang"] == "ru" else "Customize list")

    # Empty results stay local and offer one reset action.
    page.locator("#catalogSearch").fill("нет такого инструмента xyz")
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 0")
    expect(page.locator("#catalogEmpty")).to_be_visible()
    page.locator("#catalogReset").click()
    page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 29")
    expect(page.locator("#catalogEmpty")).to_be_hidden()

    # The experimental planner is still available behind its own disclosure
    # when the browser reports a usable local model (mocked in this context).
    page.wait_for_function("document.documentElement.dataset.aiPlan === 'available'")
    expect(page.locator("#catalogAi")).to_be_visible()
    page.locator("#catalogAi > summary").click()
    expect(page.locator("#aiPlanner textarea")).to_be_visible()

    # The optional file-first shortcut suggests compatible tools and hands the
    # chosen file over without asking the user to pick it again.
    file_button = page.locator("#catalogFileButton")
    expect(file_button).to_be_visible()
    expect(file_button).to_contain_text("Подобрать по файлу" if case["lang"] == "ru" else "Pick a file")
    assert file_button.locator("use").get_attribute("href").endswith("#icon-file-plus")
    ru = case["lang"] == "ru"
    note = page.locator("#catalogFileRouteNote")
    more = page.locator(".catalog-file-route__more")
    page.locator("#catalogFileInput").set_input_files(str(PHOTO))
    route = page.locator("#catalogFileRoute")
    expect(route).to_be_visible()
    expect(page.locator("#catalogFileRouteFile")).to_contain_text("photo-1000x500.png")
    expect(note).to_be_visible()
    expect(note).to_contain_text(
        "Файл уже выбран — откроется в выбранном сервисе." if ru else "Your file is already selected"
    )
    expect(page.locator(".catalog-file-route__item")).to_have_count(11)
    assert page.locator(".catalog-file-route__item:visible").count() == 4
    assert page.locator(".catalog-file-route__item").first.get_attribute("data-tool-id") == "compress"
    expect(more).to_be_visible()
    expect(more).to_have_attribute("aria-expanded", "false")
    expect(more).to_contain_text("Показать ещё 7 инструментов" if ru else "Show 7 more tools")
    page.locator("#catalogFileRouteClear").click()
    expect(route).to_be_hidden()
    expect(note).to_be_hidden()
    expect(more).to_have_count(0)
    expect(file_button).to_be_focused()
    # Choosing a file again resets the disclosure to four visible items.
    page.locator("#catalogFileInput").set_input_files(str(PHOTO))
    expect(route).to_be_visible()
    expect(page.locator(".catalog-file-route__item:visible")).to_have_count(4)
    more = page.locator(".catalog-file-route__more")
    expect(more).to_have_attribute("aria-expanded", "false")
    more.click()
    expect(more).to_have_attribute("aria-expanded", "true")
    expect(more).to_contain_text("Свернуть" if ru else "Show fewer")
    expect(page.locator(".catalog-file-route__item:visible")).to_have_count(11)
    more.click()
    expect(more).to_have_attribute("aria-expanded", "false")
    expect(page.locator(".catalog-file-route__item:visible")).to_have_count(4)
    more.click()
    expect(page.locator(".catalog-file-route__item:visible")).to_have_count(11)
    page.locator('.catalog-file-route__item[data-tool-id="photos-to-pdf"]').click()
    target = origin + ("/foto-v-pdf/" if case["lang"] == "ru" else "/en/photos-to-pdf/")
    expect(page).to_have_url(target)
    expect(page.locator(".queue-item")).to_have_count(1)
    expect(page.locator(".queue-item").first).to_have_attribute("title", "photo-1000x500.png")

    assert not errors, (case["lang"], errors)
    context.close()


def check_mobile(browser, origin, case):
    for width in (390, 360, 320):
        page = browser.new_page(locale='ru-RU', viewport={"width": width, "height": 740}, has_touch=True)
        page.goto(origin + case["route"])
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        assert_header_single_row(page, f"catalog {case['lang']} {width}", mobile=True)
        expect(page.locator("#catalogSearch")).to_be_visible()
        expect(page.locator(".catalog-card").first).to_be_visible()
        expect(page.locator(".catalog-quick__list a")).to_have_count(5)
        expect(page.locator(".catalog-quick__list a").first).to_be_visible()
        edit_box = page.locator("#catalogEdit").bounding_box()
        assert edit_box and edit_box["height"] >= 44, (case["lang"], width, edit_box)
        columns = page.eval_on_selector(
            ".catalog-grid", "grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length"
        )
        assert columns == 1, f"{case['lang']} {width}: expected one column, got {columns}"
        page.locator("#catalogSearch").fill(case["query"])
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 1")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        page.locator("#catalogSearchClear").click()
        edit = page.locator("#catalogEdit")
        expect(edit).to_be_visible()
        edit.tap()
        expect(page.locator("#catalogEditHint")).to_be_visible()
        expect(page.locator(".catalog-card__eye:visible")).to_have_count(29)
        card = page.locator(".catalog-card").first
        card.tap()
        expect(card).to_have_attribute("aria-pressed", "true")
        card.tap()
        expect(card).to_have_attribute("aria-pressed", "false")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        edit.tap()
        expect(page.locator("#catalogEditHint")).to_be_hidden()
        expect(page.locator(".catalog-card__eye:visible")).to_have_count(0)
        page.locator('.catalog-filters [data-category="text"]').tap()
        page.wait_for_function("document.querySelectorAll('.catalog-card:not([hidden])').length === 5")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        expect(page.locator("#catalogFileButton")).to_be_visible()
        page.locator("#catalogFileInput").set_input_files(str(PHOTO))
        route = page.locator("#catalogFileRoute")
        expect(route).to_be_visible()
        expect(page.locator("#catalogFileRouteNote")).to_be_visible()
        expect(page.locator(".catalog-file-route__item")).to_have_count(11)
        expect(page.locator(".catalog-file-route__item:visible")).to_have_count(4)
        more = page.locator(".catalog-file-route__more")
        expect(more).to_be_visible()
        expect(more).to_have_attribute("aria-expanded", "false")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        more.tap()
        expect(more).to_have_attribute("aria-expanded", "true")
        expect(page.locator(".catalog-file-route__item:visible")).to_have_count(11)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        more.tap()
        expect(more).to_have_attribute("aria-expanded", "false")
        expect(page.locator(".catalog-file-route__item:visible")).to_have_count(4)
        page.locator("#catalogFileRouteClear").tap()
        expect(route).to_be_hidden()
        expect(page.locator("#catalogFileRouteNote")).to_be_hidden()
        expect(more).to_have_count(0)
        tool_route = "/szhat-foto/" if case["lang"] == "ru" else "/en/batch-image-compressor/"
        page.goto(origin + tool_route)
        assert_header_single_row(page, f"tool {case['lang']} {width}", mobile=True)
        expect(page.locator("main .back-to-catalog")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (case["lang"], width)
        page.close()


def check_ai_fallback(browser, origin):
    # Without local model APIs, or with LanguageModel present but unavailable
    # (Chrome 159 on this machine), the planner must stay hidden in every state.
    cases = (
        ("removed", REMOVE_AI_APIS, "/", "объединить"),
        ("removed", REMOVE_AI_APIS, "/en/", "merge"),
        ("unavailable", UNAVAILABLE_PLANNER, "/", "объединить"),
        ("unavailable", UNAVAILABLE_PLANNER, "/en/", "merge"),
    )
    for label, script, route, query in cases:
        context = browser.new_context(locale="ru-RU", viewport={"width": 1280, "height": 950})
        context.add_init_script(script)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + route)
        page.wait_for_function("document.documentElement.dataset.aiPlan === 'unavailable'")
        planner = page.locator("#catalogAi")
        expect(planner).to_be_hidden()
        page.locator("#catalogSearch").fill(query)
        expect(planner).to_be_hidden()
        page.locator("#catalogSearchClear").click()
        expect(planner).to_be_hidden()
        page.locator('.catalog-filters [data-category="pdf"]').click()
        expect(planner).to_be_hidden()
        page.locator('.catalog-filters [data-category="all"]').click()
        expect(planner).to_be_hidden()
        assert not errors, (label, route, errors)
        context.close()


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
        check_ai_fallback(browser, origin)
        check_locale_routing(browser, origin)
        browser.close()
    print("stage 4 catalog: ok")


if __name__ == "__main__":
    main()

"""Stage 3 checks: poster printing and crop editor keep one decision surface."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import tempfile
import threading

from pypdf import PdfWriter

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
PHOTO = ROOT / "tests" / "fixtures" / "photo-1000x500.png"
VTT = ROOT / "tests" / "fixtures" / "stage3" / "sample.vtt"
PDF = ROOT / "tests" / "fixtures" / "merge-a.pdf"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def visible(page, selector):
    locator = page.locator(selector)
    return locator.count() == 1 and locator.is_visible()


def check_poster(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950}, accept_downloads=True)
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
    expect(page.locator(".preview-auto-note")).to_be_visible()
    assert "обновляются автоматически" in page.locator(".preview-auto-note").text_content()
    expect(page.locator("#posterQuality")).to_be_visible()
    assert "dpi" in page.locator("#posterQuality").text_content()
    assert "42 dpi" in page.locator("#posterQuality").text_content()
    expect(page.locator(".poster-action-bar")).to_be_visible()
    expect(page.locator(".poster-action-bar")).to_contain_text("лист")
    download_box = page.locator("#downloadBtn").bounding_box()
    assert download_box and download_box["y"] + download_box["height"] <= 950, download_box
    expect(page.locator(".poster-result")).to_be_visible()
    expect(page.locator("#widthCm")).to_be_visible()
    expect(page.locator("#removeImage")).to_have_class("icon-button image-info__remove")
    assert page.locator("#removeImage").inner_text().strip() == ""
    assert page.locator("#removeImage").get_attribute("data-tip") == "Удалить"
    assert page.locator("#removeImage").get_attribute("aria-label") == "Удалить изображение"
    # Margin and overlap share one row and must start on the same baseline.
    margin_box = page.locator("#fieldMargin").bounding_box()
    overlap_box = page.locator("#fieldOverlap").bounding_box()
    assert abs(margin_box["y"] - overlap_box["y"]) < 1, (margin_box, overlap_box)
    expect(page.locator("#fieldPaper")).to_be_visible()
    assert page.locator("#fieldPaper").evaluate("el => !el.closest('details.advanced')"), (
        "paper size must stay in the main settings"
    )
    expect(page.locator("#fieldUnit")).to_be_visible()
    assert page.locator("#fieldUnit").evaluate("el => !el.closest('details.advanced')"), (
        "width units must stay next to the width"
    )
    expect(page.locator("#calibrationBlock")).to_be_visible()
    expect(page.locator("#calibration")).to_be_visible()
    expect(page.locator("#calibrationTitle")).to_contain_text("тестовый лист")
    expect(page.locator("#calibrationDescription")).to_contain_text("100%")
    expect(page.locator("#printHint")).to_be_visible()
    expect(page.locator("#printCalibration")).to_be_hidden()
    page.locator("#calibration").check()
    expect(page.locator("#printCalibration")).to_be_visible()
    expect(page.locator("#printCalibration")).to_contain_text("Сначала распечатайте страницу 1")
    expect(page.locator("#printHint")).to_be_hidden()
    expect(page.locator("#pageCount")).to_have_text("7")
    page.locator("#calibration").uncheck()
    expect(page.locator("#printCalibration")).to_be_hidden()
    expect(page.locator("#printHint")).to_be_visible()

    page.locator('input[name="unit"][value="in"]').check()
    page.wait_for_timeout(200)
    assert page.locator("#widthCm").input_value().startswith("23.622")
    page.locator("#widthCm").fill("24")
    page.locator("#widthCm").press("Enter")
    page.wait_for_timeout(300)
    expect(page.locator("#heightOut")).to_contain_text("12")
    assert "дюйм" in page.locator("#heightOut").text_content()
    page.locator('input[name="unit"][value="cm"]').check()
    page.wait_for_timeout(200)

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

    page.locator(".rename-file").click()
    page.locator(".rename-dialog input").fill("Плакат")
    page.locator(".rename-dialog input").press("Enter")
    with page.expect_download(timeout=60000) as download:
        page.locator("#downloadBtn").click()
    assert download.value.suggested_filename == "Плакат.pdf"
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

    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/print-image-on-multiple-pages/")
    page.locator("#fileInput").set_input_files(str(PHOTO))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#widthLabel")).to_have_text("Poster width")
    expect(page.locator("#fieldPaper")).to_be_visible()
    expect(page.locator("#fieldUnit")).to_be_visible()
    expect(page.locator("#calibrationTitle")).to_have_text("Add a 50 × 50 mm test sheet")
    expect(page.locator("#calibrationDescription")).to_contain_text("100% actual size")
    expect(page.locator("#calibration")).to_be_visible()
    assert page.locator("#fieldUnit").evaluate("el => !el.closest('details.advanced')")
    expect(page.locator("#downloadBtn")).to_contain_text("Download PDF")
    assert "update automatically" in page.locator(".preview-auto-note").text_content()
    expect(page.locator("#posterQuality")).to_be_visible()
    assert "42 dpi" in page.locator("#posterQuality").text_content()
    expect(page.locator(".poster-action-bar")).to_be_visible()
    page.close()


def check_crop(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950}, accept_downloads=True)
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

    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/crop-image/")
    page.locator("#fileInput").set_input_files(str(PHOTO))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#cropBtn")).to_have_text("Crop photo")
    expect(page.locator("#clearAll")).to_contain_text("Clear")
    page.close()


def check_subtitles(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950}, accept_downloads=True)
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

    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/subtitle-sync/")
    page.locator("#fileInput").set_input_files(str(VTT))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#clearAll")).to_contain_text("Clear")
    expect(page.locator("#downloadBtn")).to_contain_text("Download VTT")
    page.close()


def check_organize(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/stranicy-pdf/")

    expect(page.locator("body")).to_have_class("tool-page organize-tool")
    assert not visible(page, ".organize-editor"), "page editor must be hidden before a file"
    assert not visible(page, "#resultBody"), "empty result must be hidden"

    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "three-pages.pdf"
        writer = PdfWriter()
        for _ in range(3):
            writer.add_blank_page(width=595, height=842)
        writer.write(str(source))

        page.locator("#fileInput").set_input_files(str(source))
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        page.wait_for_timeout(300)
        expect(page.locator(".pdf-page")).to_have_count(3)
        assert page.locator(".pdf-page__index").all_text_contents() == ["1", "2", "3"]
        expect(page.locator("#selectedCount")).to_contain_text("0")
        expect(page.locator("#exportBtn")).to_be_enabled()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

        initial = page.locator(".pdf-page").evaluate_all("els => els.map(e => e.dataset.key)")
        page.locator(".pdf-page__frame").first.drag_to(page.locator(".pdf-page__frame").nth(2))
        page.wait_for_timeout(300)
        dragged = page.locator(".pdf-page").evaluate_all("els => els.map(e => e.dataset.key)")
        assert dragged != initial, "drag must change the page order"
        assert sorted(dragged) == sorted(initial), dragged
        assert page.locator(".pdf-page__index").all_text_contents() == ["1", "2", "3"]

        page.locator(".pdf-page__check input").first.check()
        expect(page.locator("#selectedCount")).to_contain_text("1")
        page.locator("#rotateBtn").click()
        assert page.locator(".pdf-page").first.get_attribute("data-rotation") == "90"
        page.locator("#deleteBtn").click()
        expect(page.locator(".pdf-page")).to_have_count(2)
        page.locator("#undoBtn").click()
        expect(page.locator(".pdf-page")).to_have_count(3)

        page.locator(".pdf-page__check input").first.check()
        page.locator("#extractBtn").click()
        expect(page.locator("#resultBody")).to_be_visible(timeout=60000)
        page.locator(".rename-file").click()
        page.locator(".rename-dialog input").fill("Извлечение")
        page.locator(".rename-dialog input").press("Enter")
        with page.expect_download() as extracted:
            page.locator("#downloadBtn").click()
        assert extracted.value.suggested_filename == "Извлечение.pdf"

        page.locator("#exportBtn").click()
        expect(page.locator("#resultBody")).to_be_visible(timeout=60000)
        with page.expect_download(timeout=30000) as download:
            page.locator("#downloadBtn").click()
        assert Path(download.value.path()).read_bytes()[:4] == b"%PDF"

        page.locator("#clearAll").click()
        page.wait_for_function("document.body.dataset.hasFile === 'false'")
        assert not visible(page, ".organize-editor")
        assert not visible(page, "#resultBody")
        assert not errors, errors

    page.close()

    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/organize-pdf/")
    page.locator("#fileInput").set_input_files(str(PDF))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#exportBtn")).to_have_text("Save PDF")
    expect(page.locator("#clearAll")).to_contain_text("Clear")
    page.close()


def check_sign(browser, origin):
    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/podpisat-pdf/")

    expect(page.locator("body")).to_have_class("tool-page sign-tool")
    assert not visible(page, ".sign-editor"), "signature editor must be hidden before a file"

    page.locator("#fileInput").set_input_files(str(PDF))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator(".sign-editor")).to_be_visible()
    expect(page.locator("#signPad")).to_be_visible()
    expect(page.locator("#pageCanvas")).to_be_visible()
    expect(page.locator("#saveBtn")).to_be_disabled()
    expect(page.locator("#fileStatus")).to_contain_text("merge-a.pdf · 1 страница")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    pad = page.locator("#signPad").bounding_box()
    page.mouse.move(pad["x"] + 40, pad["y"] + 80)
    page.mouse.down()
    page.mouse.move(pad["x"] + 120, pad["y"] + 110, steps=6)
    page.mouse.move(pad["x"] + 200, pad["y"] + 70, steps=6)
    page.mouse.up()
    page.wait_for_timeout(300)

    stage = page.locator("#previewStage").bounding_box()
    page.mouse.click(stage["x"] + stage["width"] / 2, stage["y"] + stage["height"] / 2)
    expect(page.locator(".sign-placement")).to_have_count(1)
    expect(page.locator("#saveBtn")).to_be_enabled()

    # Any colour is available next to the presets and recolours the ink.
    page.evaluate("""() => {
        const input = document.getElementById('signColorInput');
        input.value = '#ff00aa';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    expect(page.locator("#signColorInput")).to_have_value("#ff00aa")
    ink = page.eval_on_selector("#signPad", """canvas => {
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        for (let index = 0; index < data.length; index += 4) {
            if (data[index + 3] > 200) return [data[index], data[index + 1], data[index + 2]];
        }
        return null;
    }""")
    assert ink == [255, 0, 170], ink

    # The selected placement resizes from its bottom-right grip.
    before = float(page.locator(".sign-placement").evaluate("el => parseFloat(el.style.width)"))
    handle = page.locator(".sign-placement__handle").bounding_box()
    page.mouse.move(handle["x"] + handle["width"] / 2, handle["y"] + handle["height"] / 2)
    page.mouse.down()
    page.mouse.move(handle["x"] + handle["width"] / 2 + 120, handle["y"] + handle["height"] / 2 + 10, steps=8)
    page.mouse.up()
    page.wait_for_timeout(200)
    after = float(page.locator(".sign-placement").evaluate("el => parseFloat(el.style.width)"))
    assert after > before, (before, after)
    assert int(page.locator("#scaleRange").input_value()) == round(after)

    page.locator("#saveBtn").click()
    expect(page.locator("#resultBody")).to_be_visible(timeout=60000)
    expect(page.locator("#downloadBtn")).to_be_visible()
    # One clear CTA after saving: the sticky save bar hides, the result is
    # scrolled into view and focused.
    expect(page.locator("#saveBtn")).to_be_hidden()
    assert page.evaluate("getComputedStyle(document.querySelector('.sign-save')).display === 'none'")
    page.wait_for_function("document.activeElement && document.activeElement.id === 'result-title'")
    page.wait_for_function("document.querySelector('#downloadBtn').getBoundingClientRect().bottom <= innerHeight")
    with page.expect_download(timeout=30000) as download:
        page.locator("#downloadBtn").click()
    assert Path(download.value.path()).read_bytes()[:4] == b"%PDF"

    # Removing a placement makes the saved PDF stale: the result closes and
    # the save bar comes back.
    page.locator("#undoBtn").click()
    expect(page.locator("#resultBody")).to_be_hidden()
    expect(page.locator("#saveBtn")).to_be_visible()
    expect(page.locator("#saveBtn")).to_be_disabled()
    assert page.evaluate("getComputedStyle(document.querySelector('.sign-save')).display !== 'none'")
    assert not errors, errors

    page.locator("#clearAll").click()
    page.wait_for_function("document.body.dataset.hasFile === 'false'")
    assert not visible(page, ".sign-editor")
    page.close()

    page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
    page.goto(origin + "/en/sign-pdf/")
    page.locator("#fileInput").set_input_files(str(PDF))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    expect(page.locator("#saveBtn")).to_have_text("Save signed PDF")
    expect(page.locator("#clearAll")).to_contain_text("Clear")
    expect(page.locator("#fileStatus")).to_contain_text("merge-a.pdf · 1 page")
    expect(page.locator("#signPadHint")).to_have_text("Sign here with a mouse or finger")
    page.close()


def check_sign_layout(browser, origin):
    """First-screen geometry, hint overlay, bottom placement and keyboard moves."""
    page = browser.new_page(locale='ru-RU', viewport={"width": 390, "height": 844}, has_touch=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/podpisat-pdf/")
    page.locator("#fileInput").set_input_files(str(PDF))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    page.wait_for_function("document.querySelector('#pageCanvas').width > 0")
    page.wait_for_timeout(200)

    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    pad = page.locator("#signPad").bounding_box()
    canvas = page.locator("#pageCanvas").bounding_box()
    save = page.locator("#saveBtn").bounding_box()
    assert pad and pad["y"] < 844 and pad["height"] <= 170, pad
    assert canvas and canvas["y"] < 844 and canvas["height"] > 100, canvas
    assert save and save["y"] < 844 and save["y"] + save["height"] <= 845, save

    expect(page.locator("#signPad")).to_have_attribute("aria-describedby", "signPadHint")
    expect(page.locator("#signPadHint")).to_be_visible()
    expect(page.locator("#signPadHint")).to_have_text("Расписывайтесь здесь мышью или пальцем")
    expect(page.locator("#placeBottomBtn")).to_be_disabled()

    page.mouse.move(pad["x"] + 40, pad["y"] + pad["height"] / 2)
    page.mouse.down()
    page.mouse.move(pad["x"] + 160, pad["y"] + pad["height"] / 2 - 20, steps=6)
    page.mouse.move(pad["x"] + 250, pad["y"] + pad["height"] / 2 + 18, steps=6)
    page.mouse.up()
    page.wait_for_timeout(200)
    expect(page.locator("#signPadHint")).to_be_hidden()
    expect(page.locator("#placeBottomBtn")).to_be_enabled()
    expect(page.locator("#saveBtn")).to_be_disabled()

    page.locator("#placeBottomBtn").click()
    expect(page.locator(".sign-placement")).to_have_count(1)
    expect(page.locator("#saveBtn")).to_be_enabled()
    placement = page.locator(".sign-placement").first
    placement_box = placement.bounding_box()
    canvas = page.locator("#pageCanvas").bounding_box()
    assert placement_box["x"] > canvas["x"] + canvas["width"] / 2, placement_box
    assert placement_box["y"] > canvas["y"] + canvas["height"] / 2, placement_box
    assert placement_box["x"] + placement_box["width"] <= canvas["x"] + canvas["width"] + 1, placement_box
    assert placement_box["y"] + placement_box["height"] <= canvas["y"] + canvas["height"] + 1, placement_box

    placement.focus()
    before_left = placement.evaluate("el => el.style.left")
    before_top = placement.evaluate("el => el.style.top")
    page.keyboard.press("ArrowLeft")
    after_left = page.locator(".sign-placement").first.evaluate("el => el.style.left")
    assert after_left != before_left, (before_left, after_left)
    assert page.evaluate("document.activeElement.classList.contains('sign-placement')")
    page.keyboard.press("ArrowUp")
    after_top = page.locator(".sign-placement").first.evaluate("el => el.style.top")
    assert after_top != before_top, (before_top, after_top)
    page.keyboard.press("Shift+ArrowRight")
    shift_left = page.locator(".sign-placement").first.evaluate("el => el.style.left")
    assert shift_left != after_left, (after_left, shift_left)
    page.keyboard.press("Delete")
    expect(page.locator(".sign-placement")).to_have_count(0)
    expect(page.locator("#saveBtn")).to_be_disabled()

    page.locator("#signClear").click()
    expect(page.locator("#signPadHint")).to_be_visible()
    assert not errors, errors
    page.close()

    page = browser.new_page(locale='ru-RU', viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/podpisat-pdf/")
    page.locator("#fileInput").set_input_files(str(PDF))
    page.wait_for_function("document.body.dataset.hasFile === 'true'")
    page.wait_for_function("document.querySelector('#pageCanvas').width > 0")
    page.wait_for_timeout(200)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    canvas = page.locator("#pageCanvas").bounding_box()
    save = page.locator("#saveBtn").bounding_box()
    assert canvas and canvas["y"] < 900, canvas
    assert save and save["y"] < 900 and save["y"] + save["height"] <= 900 + 1, save
    assert not errors, errors
    page.close()


def check_media(browser, origin):
    cases = [
        ("/konvertirovat-video/", "/en/video-converter/", "#convertBtn"),
        ("/video-v-gif/", "/en/video-to-gif/", "#startBtn"),
        ("/video-v-mp3/", "/en/video-to-mp3/", "#startBtn"),
        ("/video-v-srt/", "/en/video-to-srt/", "#startBtn"),
    ]
    video = ROOT / "tests" / "fixtures" / "media" / "with-audio.mp4"
    for ru_route, en_route, action in cases:
        for route in (ru_route, en_route):
            page = browser.new_page(locale='ru-RU', viewport={"width": 1280, "height": 950})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(origin + route)
            expect(page.locator("body")).to_have_class(re.compile(r"tool-page media-tool.*"))
            assert not visible(page, ".result-panel"), f"{route}: empty result must be hidden"
            page.locator("#fileInput").set_input_files(str(video))
            page.wait_for_function("document.body.dataset.hasFile === 'true'")
            page.wait_for_timeout(300)
            assert not visible(page, ".result-panel"), f"{route}: result must stay hidden before processing"
            expect(page.locator(action)).to_be_visible()
            expect(page.locator("#clearAll")).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
            assert not errors, (route, errors)
            page.close()


def check_mobile(browser, origin):
    for route in ["/pechat-na-a4/", "/en/print-image-on-multiple-pages/", "/obrezat-foto/", "/en/crop-image/"]:
        page = browser.new_page(locale='ru-RU', viewport={"width": 320, "height": 740}, has_touch=True)
        page.goto(origin + route)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.locator("#fileInput").set_input_files(str(PHOTO))
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        if "pechat" in route or "print" in route:
            expect(page.locator("#downloadBtn")).to_be_visible()
            expect(page.locator(".poster-action-bar")).to_be_visible()
            expect(page.locator("#posterQuality")).to_be_visible()
            assert "dpi" in page.locator("#posterQuality").text_content()
            box = page.locator("#downloadBtn").bounding_box()
            assert box and box["y"] + box["height"] <= 740, box
        else:
            expect(page.locator("#cropBtn")).to_be_visible()
        page.close()

    for route in ["/sinhronizaciya-subtitrov/", "/en/subtitle-sync/"]:
        page = browser.new_page(locale='ru-RU', viewport={"width": 320, "height": 740}, has_touch=True)
        page.goto(origin + route)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.locator("#fileInput").set_input_files(str(VTT))
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        expect(page.locator("#downloadBtn")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.close()

    video = ROOT / "tests" / "fixtures" / "media" / "with-audio.mp4"
    for route, selector, fixture in [
        ("/stranicy-pdf/", "#exportBtn", PDF),
        ("/en/organize-pdf/", "#exportBtn", PDF),
        ("/podpisat-pdf/", "#saveBtn", PDF),
        ("/en/sign-pdf/", "#saveBtn", PDF),
        ("/konvertirovat-video/", "#convertBtn", video),
        ("/en/video-converter/", "#convertBtn", video),
        ("/video-v-gif/", "#startBtn", video),
        ("/en/video-to-gif/", "#startBtn", video),
        ("/video-v-mp3/", "#startBtn", video),
        ("/en/video-to-mp3/", "#startBtn", video),
        ("/video-v-srt/", "#startBtn", video),
        ("/en/video-to-srt/", "#startBtn", video),
    ]:
        page = browser.new_page(locale='ru-RU', viewport={"width": 320, "height": 740}, has_touch=True)
        page.goto(origin + route)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), route
        page.locator("#fileInput").set_input_files(str(fixture))
        page.wait_for_function("document.body.dataset.hasFile === 'true'")
        expect(page.locator(selector)).to_be_visible()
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
        check_organize(browser, origin)
        check_sign(browser, origin)
        check_sign_layout(browser, origin)
        check_media(browser, origin)
        check_mobile(browser, origin)
        browser.close()
    print("stage 3 complex tools: ok")


if __name__ == "__main__":
    main()

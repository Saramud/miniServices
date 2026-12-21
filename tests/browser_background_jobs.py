"""Check all 29 tools through internal navigation, with controlled processing time."""
from contextlib import ExitStack
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import threading

from playwright.sync_api import expect, sync_playwright

from browser_ai import MOCKS, QuietHandler, fill_paste
from browser_untimed_speech import WORKER


TRANSLATOR = MOCKS + """
window.steps = [];
window.Summarizer.create = async () => ({
  destroy() {},
  summarize: () => new Promise(resolve => steps.push(() => resolve('Short summary.'))),
});
window.Translator.create = async () => ({
  destroy() {},
  translate: text => new Promise((resolve, reject) => {
    steps.push(ok => ok ? resolve('translated ' + text) : reject(new Error('test')));
  }),
});
"""
SRT = b'1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld\n'
FIXTURES = Path(__file__).parent / 'fixtures'

# Hold worker messages, blob reads and canvas exports until the tool is off screen.
# Even small fixtures then exercise the actual navigation and result handlers.
HOLD = """
() => {
  const held = [];
  const restore = [];
  const read = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = async function () {
    await new Promise(resolve => held.push(resolve));
    return read.call(this);
  };
  restore.push(() => { Blob.prototype.arrayBuffer = read; });
  for (const [proto, key] of [[Worker.prototype, 'postMessage'], [HTMLCanvasElement.prototype, 'toBlob']]) {
    const original = proto[key];
    proto[key] = function (...args) { held.push(() => original.apply(this, args)); };
    restore.push(() => { proto[key] = original; });
  }
  window.releaseWork = () => {
    restore.forEach(fn => fn());
    held.forEach(fn => fn());
  };
}
"""


def advance(page, success=True):
    page.wait_for_function('steps.length > 0')
    page.evaluate('ok => steps.shift()(ok)', success)


def check_editor(page, origin):
    url = origin + '/en/translate-subtitles/?example=1'
    page.goto(url)
    page.locator('#fileInput').set_input_files({
        'name': 'private.srt', 'mimeType': 'application/x-subrip', 'buffer': SRT,
    })
    badge = page.locator('.site-header .job-badge')
    page.locator('#translateBtn').click()
    expect(badge).to_have_count(0)
    expect(page).to_have_title(re.compile(r'^(⏳|\d+% ·) Translate subtitles'))
    page.locator('.site-nav a.key').click()
    expect(badge).to_contain_text('Translate subtitles')
    expect(badge).to_have_attribute('data-status', 'running')
    assert 'private.srt' not in badge.get_attribute('title')
    expect(page).to_have_title(re.compile(r'^(⏳|\d+% ·) Translate subtitles'))
    card = page.locator('a.catalog-card[href="./translate-subtitles/"]')
    expect(card).to_have_class(re.compile(r'is-running'))
    expect(card.locator('.catalog-card__status')).to_be_visible()
    expect(card.locator('.catalog-card__status')).to_contain_text('Running')
    advance(page)
    expect(badge).to_contain_text('50%')
    expect(page).to_have_title(re.compile(r'^50% · Translate subtitles'))
    expect(card.locator('.catalog-card__status')).to_contain_text('Running · 50%')
    page.locator('.lang-switch').click()
    expect(badge).to_contain_text('Перевести субтитры')
    expect(page).to_have_title(re.compile(r'^50% · Перевести субтитры'))
    ru_card = page.locator('a.catalog-card[href="./perevesti-subtitry/"]')
    expect(ru_card).to_have_class(re.compile(r'is-running'))
    expect(ru_card.locator('.catalog-card__status')).to_contain_text('Выполняется · 50%')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    advance(page)
    expect(badge).to_contain_text('готово')
    expect(page).to_have_title(re.compile(r'^✓ Перевести субтитры — готово$'))
    expect(ru_card).not_to_have_class(re.compile(r'is-running'))
    expect(ru_card.locator('.catalog-card__status')).to_be_hidden()
    badge.click()
    expect(page).to_have_url(url)
    expect(badge).to_have_count(0)
    expect(page).to_have_title(re.compile(r'^Translate subtitles'))
    expect(page.locator('[data-cue="1"]')).to_have_value('translated World')
    # The cached header must not keep a stale ready link.
    page.locator('.site-nav a.key').click()
    expect(page).to_have_url(origin + '/en/')
    expect(badge).to_have_count(0)
    page.go_back()
    expect(page).to_have_url(url)
    for status in ['failed', 'partial', 'cancel']:
        page.locator('#translateBtn').click()
        page.locator('.brand').click()
        expect(badge).to_have_attribute('data-status', 'running')
        if status == 'partial':
            advance(page)
        if status != 'cancel':
            advance(page, False)
            expect(badge).to_have_attribute('data-status', status)
        badge.click()
        expect(page).to_have_url(url)
        if status == 'cancel':
            page.locator('#cancelBtn').click()
            advance(page)
            page.locator('.brand').click()
            expect(page).to_have_url(origin + '/en/')
            expect(badge).to_have_count(0)


def check_device_limits(browser, origin):
    for memory, cores, size, minutes in [(8, 8, '512 MiB', '60 minutes'), (2, 8, '128 MiB', '15 minutes')]:
        context = browser.new_context(locale='en-US')
        context.add_init_script(
            f"Object.defineProperty(navigator,'deviceMemory',{{get:()=>{memory}}});"
            f"Object.defineProperty(navigator,'hardwareConcurrency',{{get:()=>{cores}}});"
        )
        page = context.new_page()
        page.goto(origin + '/en/audio-to-text/')
        expect(page.locator('#deviceSizeValue')).to_have_text(f'up to {size}')
        expect(page.locator('[data-file-limits]')).to_contain_text(f'up to {size} and {minutes}')
        expect(page.locator('[data-limit-facts]')).to_contain_text(f'{size} · {minutes}')
        expect(page.locator('[data-duration-hint]')).to_contain_text(minutes)
        page.locator('.device-size summary').click()
        expect(page.locator('.device-size p')).to_contain_text(
            f'The limit for your device is {"512" if memory == 8 else "128"} MiB'
        )
        expect(page.locator('.device-size p')).to_contain_text(f'{memory} GiB RAM')
        if memory == 2:
            page.evaluate("""() => {
              const input = document.querySelector('#fileInput');
              const file = new File(['x'], 'big.mp3', { type: 'audio/mpeg' });
              Object.defineProperty(file, 'size', { value: 129 * 1024 * 1024 });
              const transfer = new DataTransfer();
              transfer.items.add(file);
              input.files = transfer.files;
              input.dispatchEvent(new Event('change'));
            }""")
            expect(page.locator('#fileErrors')).to_contain_text('larger than 128 MiB')
            expect(page.locator('#fileErrors')).to_contain_text('The limit for your device is 128 MiB')
        page.close()
        context.close()


def check_document(page, origin):
    page.goto(origin + '/en/translate-pdf/')
    fill_paste(page, 'Hello world.')
    page.get_by_role('button', name='Translate text', exact=True).click()
    page.locator('.brand').click()
    badge = page.locator('.job-badge')
    expect(badge).to_contain_text('Translate PDF')
    expect(badge).to_have_attribute('data-status', 'running')
    advance(page)
    expect(badge).to_have_attribute('data-status', 'done')
    page.locator('a[href="./summarize-pdf/"]').first.click()
    expect(page).to_have_url(origin + '/en/summarize-pdf/')
    expect(page.locator('.ai-box')).to_be_attached()
    page.locator('#fileInput').set_input_files(FIXTURES / 'stage3/notes.txt')
    page.get_by_role('button', name='Create summary', exact=True).click()
    page.locator('.brand').click()
    expect(badge).to_have_count(2)
    expect(badge.filter(has_text='Summarize PDF')).to_have_attribute('data-status', 'running')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    badge.filter(has_text='Translate PDF').click()
    expect(page.locator('.ai-text')).to_contain_text('translated Hello world.')
    expect(badge).to_have_count(1)
    advance(page)
    expect(badge).to_have_attribute('data-status', 'done')
    badge.click()
    expect(page.locator('textarea.ai-editor')).to_have_value('Short summary.')
    expect(badge).to_have_count(0)


def check_tools(page, origin):
    page.route('**/video-v-srt/worker.js', lambda route: route.fulfill(body=WORKER, content_type='text/javascript'))
    clip = 'media/with-audio.mp4'
    for route, source, button, status in [
        ('sign-pdf', 'vision/mixed.pdf', 'saveBtn', 'done'),
        ('organize-pdf', 'vision/mixed.pdf', 'exportBtn', 'done'),
        ('split-pdf', 'vision/mixed.pdf', 'splitBtn', 'done'),
        ('merge-pdf', 'vision/mixed.pdf', 'mergeBtn', 'done'),
        ('crop-image', 'vision/english.png', 'cropBtn', 'done'),
        ('id-photo-maker', 'vision/grace-hopper.jpg', 'startBtn', 'done'),
        ('print-image-on-multiple-pages', 'vision/english.png', 'downloadBtn', 'done'),
        ('subtitle-sync', 'stage3/sample.srt', None, 'done'),
        ('batch-image-compressor', 'vision/english.png', 'compressBtn', 'done'),
        ('pdf-to-jpg', 'vision/mixed.pdf', 'renderBtn', 'done'),
        ('compress-pdf', 'vision/mixed.pdf', 'compressBtn', 'done'),
        ('image-converter', 'vision/english.png', 'convertBtn', 'done'),
        ('heic-to-jpg', 'media/landscape.heic', 'convertBtn', 'done'),
        ('remove-exif', 'vision/english.png', 'cleanBtn', 'done'),
        ('resize-image', 'vision/english.png', 'resizeBtn', 'done'),
        ('video-to-mp3', clip, 'startBtn', 'done'),
        ('video-to-gif', clip, 'startBtn', 'done'),
        ('compress-video', clip, 'startBtn', 'done'),
        ('video-converter', clip, 'convertBtn', 'done'),
        ('audio-to-text', 'stage3/english.wav', 'startBtn', 'partial'),
        ('video-to-srt', 'stage3/english.wav', 'startBtn', 'partial'),
        ('document-scanner', 'stage3/skewed.png', 'startBtn', 'done'),
        ('image-to-text', 'vision/english.png', 'startBtn', 'done'),
        ('pdf-to-text', 'vision/mixed.pdf', 'startBtn', 'done'),
        ('remove-background', 'vision/product.png', 'startBtn', 'done'),
        ('photos-to-pdf', 'vision/english.png', 'buildBtn', 'done'),
    ]:
        print('Checking', route, flush=True)
        url = f'{origin}/en/{route}/'
        page.goto(url)
        inputs = [FIXTURES / source]
        if route == 'merge-pdf':
            inputs.append(FIXTURES / 'vision/21-scans.pdf')
        if not button:
            page.evaluate(HOLD)
        page.locator('#fileInput').set_input_files(inputs)
        if route == 'crop-image':
            page.locator('#rotateRight').click()
        if route == 'sign-pdf':
            pad = page.locator('#signPad')
            pad.scroll_into_view_if_needed()
            rect = pad.bounding_box()
            page.mouse.move(rect['x'] + 30, rect['y'] + 30)
            page.mouse.down()
            page.mouse.move(rect['x'] + 120, rect['y'] + 70, steps=6)
            page.mouse.up()
            page.locator('#previewStage').click()
        if route == 'video-to-gif':
            page.locator('#gifEnd').fill('2')
        if route == 'batch-image-compressor':
            page.locator('#compressionAdvanced summary').click()
            page.locator('input[value="jpeg"]').check()
        if button:
            start = page.locator('#' + button)
            expect(start).to_be_enabled()
            page.evaluate(HOLD)
            start.click()
        expect(page.locator('body')).to_have_attribute('data-tool-state', 'processing')
        page.locator('.brand').click()
        badge = page.locator('.site-header .job-badge')
        expect(badge).to_have_attribute('data-status', 'running')
        expect(badge).to_have_attribute('href', f'/en/{route}/')
        assert not badge.inner_text().startswith('Task:')
        assert Path(source).name not in (page.evaluate("localStorage.getItem('miniServices.job.v1')") or '')
        page.evaluate('releaseWork()')
        expect(badge).to_have_attribute('data-status', status, timeout=60000)
        page.locator('.lang-switch').click()
        expect(page).to_have_url(origin + '/')
        expect(badge).to_have_attribute('data-status', status)
        badge.click()
        expect(page).to_have_url(url)
        expect(badge).to_have_count(0)
        expect(page.locator('body')).to_have_attribute('data-tool-state', 'success' if status == 'done' else 'partial-success')


def run():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory='dist')) as server, ExitStack() as cleanup, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('MINISERVICES_BROWSER', 'chrome')
        browser = pw.chromium.launch(channel=channel) if channel == 'chrome' else getattr(pw, channel).launch()
        page = browser.new_page(viewport={'width': 320, 'height': 760})
        page.set_default_timeout(8000)
        page.add_init_script(TRANSLATOR)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        check_editor(page, origin)
        check_device_limits(browser, origin)
        check_document(page, origin)
        check_tools(page, origin)
        assert not errors, errors
        browser.close()
        print(f'PASS {channel}: 29 tools, catalog running cards, multiple badges, tab progress, adaptive limits, return, error, partial, cancel and 320px')


if __name__ == '__main__':
    run()

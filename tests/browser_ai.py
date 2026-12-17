"""Deterministic UI/lifecycle tests. API doubles do not assess real model quality."""
from functools import partial
from contextlib import ExitStack
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
from pypdf import PdfReader, PdfWriter
from playwright.sync_api import sync_playwright, expect

MOCKS = r"""
window.__aiCreates = []; window.__aiDestroyed = []; window.__aiDelay = 0;
window.__availability = 'downloadable';
for (const name of ['Translator','Summarizer','LanguageModel','LanguageDetector']) {
  Object.defineProperty(window, name, {configurable:true, value: {
    availability: async () => window.__availability,
    create: (options) => {
      window.__aiCreates.push({ name, options, active: navigator.userActivation.isActive });
      const m = new EventTarget(); options.monitor(m);
      queueMicrotask(() => { const e = new Event('downloadprogress'); e.loaded=.5; m.dispatchEvent(e); });
      return Promise.resolve({
        destroy: () => window.__aiDestroyed.push(name),
        inputQuota: 5000,
        measureInputUsage: async text => text.length,
        translate: async text => {
          if (window.__aiDelay) await new Promise(resolve => setTimeout(resolve, window.__aiDelay));
          if (options.signal.aborted) throw options.signal.reason;
          return 'translated:' + text;
        },
        summarize: async () => 'A concise summary of the document.',
        detect: async () => [{detectedLanguage:'en', confidence:.99}],
        prompt: async (_input, config) => config.responseConstraint
          ? JSON.stringify({steps:['compress','photos-to-pdf']}) : 'A blue square on a white background.',
      });
    },
  }});
}
"""

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            # Navigation may cancel an in-flight local asset download.
            pass

def fill_paste(page, text):
    page.evaluate("() => { const box = document.getElementById('pasteText'); if (box) box.open = true; }")
    page.locator('#documentText').fill(text)


def run():
    Path('.playwright-mcp').mkdir(exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory='dist')) as server, ExitStack() as cleanup, tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='chrome')
        errors, external = [], []
        context = browser.new_context(locale='ru-RU', viewport={'width': 1280, 'height': 900}, accept_downloads=True)
        context.add_init_script(MOCKS)
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: external.append(request.url) if not request.url.startswith((origin,'blob:','data:')) else None)

        page.goto(origin+'/en/translate-pdf/')
        fill_paste(page, 'Hello world. This is a document for translation.')
        translate = page.get_by_role('button', name='Translate text', exact=True)
        expect(translate).to_be_enabled()
        assert page.evaluate('__aiCreates.length') == 0
        translate.click()
        expect(page.locator('.ai-text')).to_contain_text('translated:Hello world')
        assert page.evaluate('__aiCreates.every(item => item.active)')
        page.get_by_role('button', name='Rename', exact=True).click()
        page.locator('.rename-dialog input').fill('Translation')
        page.locator('.rename-dialog input').press('Enter')
        with page.expect_download() as downloaded:
            page.get_by_role('button', name='Download TXT', exact=True).click()
        assert downloaded.value.suggested_filename == 'Translation.txt'
        assert Path(downloaded.value.path()).read_text(encoding='utf-8').startswith('Page 1')
        page.screenshot(path='.playwright-mcp/ai-pdf-desktop.png', full_page=True)

        with page.expect_download() as downloaded:
            page.get_by_role('button', name='Download translated PDF', exact=True).click()
        assert downloaded.value.suggested_filename == 'Translation.pdf'
        output = Path(tmp)/'translation.pdf'
        downloaded.value.save_as(output)
        pdf = PdfReader(output)
        assert len(pdf.pages) == 1
        assert len(pdf.pages[0].images) == 1
        downloaded.value.save_as('.playwright-mcp/ai-translated-output.pdf')
        print('PASS: text translation, user activation, TXT and valid PDF download')

        # A new input immediately removes an old translation and cancels work.
        fill_paste(page, 'New text')
        expect(page.locator('.ai-text')).to_have_count(0)
        page.evaluate('__aiDelay = 1000')
        translate.click()
        page.get_by_role('button', name='Cancel', exact=True).click()
        page.wait_for_timeout(1100)
        expect(page.locator('.ai-text')).to_have_count(0)
        expect(translate).to_be_enabled()
        assert page.evaluate('__aiDestroyed.length >= 2')
        page.evaluate('__aiDelay = 0')
        print('PASS: cancellation and stale output invalidation')

        # Scans, encrypted input and recovery through a local text-layer PDF.
        scan = Path(tmp)/'scan.pdf'; writer = PdfWriter(); writer.add_blank_page(width=200,height=300)
        with scan.open('wb') as stream: writer.write(stream)
        page.locator('#fileInput').set_input_files(scan)
        expect(page.locator('#fileStatus')).to_contain_text('no text layer')
        page.locator('#fileInput').set_input_files('tests/fixtures/encrypted.pdf')
        expect(page.locator('#fileStatus')).to_contain_text('Could not open')
        fill_paste(page, 'Recovered text')
        expect(translate).to_be_enabled()
        print('PASS: scan/password errors and recovery')

        # A local fixture with two text pages and an empty middle page exercises
        # extraction and page ordering without depending on the user's Downloads.
        pdf_input = Path(tmp)/'text-pages.pdf'
        import subprocess
        subprocess.run(['node', '--input-type=module', '-e', '''
          import { PDFDocument, StandardFonts } from 'pdf-lib';
          import fs from 'node:fs';
          const pdf = await PDFDocument.create();
          const font = await pdf.embedFont(StandardFonts.Helvetica);
          pdf.addPage().drawText('FIRST PAGE', {font});
          pdf.addPage();
          pdf.addPage().drawText('LAST PAGE', {font});
          fs.writeFileSync(process.argv[1], await pdf.save());
        ''', str(pdf_input)], check=True)
        page.locator('#fileInput').set_input_files(pdf_input)
        expect(page.locator('#fileStatus')).to_contain_text('Without text: 1')
        translate.click()
        expect(page.locator('.ai-text')).to_contain_text('Page 3\ntranslated:LAST PAGE')
        with page.expect_download() as downloaded:
            page.get_by_role('button', name='Download translated PDF', exact=True).click()
        assert len(PdfReader(downloaded.value.path()).pages) == 3
        print('PASS: PDF extraction, source page order and empty-page preservation')

        # A multi-file handoff must not silently discard all but the first file.
        page.goto(origin+'/en/translate-pdf/')
        page.wait_for_function("document.querySelector('.ai-box')")
        page.evaluate('''async () => {
          const handoff = await import('../../shared/handoff.js');
          const outputs = ['first.pdf','second.pdf'].map(filename => ({
            blob:new Blob(['pdf'],{type:'application/pdf'}),filename,kind:'pdf',
          }));
          handoff.stageTransfer(new URL(location.href),outputs);
          handoff.receiveTransfer(document.body);
        }''')
        expect(page.locator('#fileStatus')).to_contain_text('accepts one document')
        expect(page.locator('#documentText')).to_have_value('')
        print('PASS: multi-file handoff rejected without silent data loss')

        page.goto(origin+'/konspekt-pdf/')
        fill_paste(page, 'Короткий документ о подготовке фотографий к печати.')
        summarize = page.get_by_role('button', name='Создать конспект', exact=True)
        expect(summarize).to_be_enabled(); summarize.click()
        expect(page.locator('.ai-text')).to_contain_text('translated:A concise summary')
        assert page.evaluate('__aiCreates.map(item=>item.name)') == ['Translator','Summarizer','Translator']
        assert page.locator('.ai-text').get_attribute('lang') == 'ru'
        print('PASS: Russian summary bridge with three user-activated sessions')

        page.goto(origin+'/en/subtitle-sync/')
        vtt = 'WEBVTT\n\nintro\n00:00:01.234 --> 00:00:03.456 align:start\n<i>Hello</i> world\nSecond line\n'
        page.locator('#fileInput').set_input_files({'name':'test.vtt','mimeType':'text/vtt','buffer':vtt.encode()})
        action = page.get_by_role('button', name='Translate subtitles', exact=True)
        expect(action).to_be_enabled(); action.click()
        expect(page.locator('.ai-text')).to_contain_text('translated:')
        with page.expect_download() as downloaded:
            page.get_by_role('button', name='Download translation', exact=True).click()
        result = Path(downloaded.value.path()).read_text(encoding='utf-8')
        assert 'intro\n00:00:01.234 --> 00:00:03.456 align:start' in result
        assert 'translated:<i>Hello</i> world' in result
        page.locator('#shiftSeconds').fill('2')
        expect(page.locator('.ai-text')).to_have_count(0)
        action.click(); expect(page.locator('.ai-text')).to_contain_text('00:00:03.234')
        page.set_viewport_size({'width':320,'height':760})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path='.playwright-mcp/ai-subtitles-mobile.png', full_page=True)
        print('PASS: VTT translation, preserved timings/markup and retiming invalidation at 320px')

        page.goto(origin+'/en/')
        page.locator('#catalogAi > summary').click()
        page.locator('#aiPlanner textarea').fill('Compress photos and make a PDF')
        suggest = page.get_by_role('button', name='Suggest steps', exact=True)
        expect(suggest).to_be_enabled(); suggest.click()
        expect(page.locator('#aiPlanner .ai-result a')).to_have_count(2)
        assert page.locator('#aiPlanner .ai-result a').nth(1).get_attribute('href').endswith('/en/photos-to-pdf/')
        page.locator('#aiPlanner .ai-result a').first.click()
        expect(page).to_have_url(origin+'/en/batch-image-compressor/')
        page.go_back()
        expect(page.locator('#aiPlanner .ai-result a')).to_have_count(2)
        print('PASS: safe catalog plan and navigation restoration')

        page.goto(origin+'/en/image-converter/')
        page.locator('#fileInput').set_input_files('tests/fixtures/photo-1000x500.png')
        page.locator('details:has(.ai-box) > summary').click()
        describe = page.get_by_role('button', name='Create description', exact=True)
        expect(describe).to_be_enabled(); describe.click()
        expect(page.locator('.ai-text')).to_have_text('A blue square on a white background.')
        assert page.locator('.ai-text').get_attribute('lang') == 'en'
        print('PASS: image description with explicit image modality')

        # Every new RU/EN route is directly accessible, including the shared app.
        for route in ['perevesti-pdf','konspekt-pdf','en/translate-pdf','en/summarize-pdf']:
            page.goto(origin+'/'+route+'/')
            expect(page.locator('.ai-box')).to_have_count(1)
            fill_paste(page, 'Text')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), route

        page.emulate_media(color_scheme='dark')
        page.mouse.move(0,0)
        page.screenshot(path='.playwright-mcp/ai-dark-mobile.png', full_page=True, animations='disabled')

        # Missing API fallback is tested without downloading browser models.
        unsupported = browser.new_context(locale='ru-RU', viewport={'width':320,'height':760})
        unsupported.add_init_script("for(const name of ['Translator','Summarizer','LanguageModel','LanguageDetector']) Object.defineProperty(window,name,{value:undefined,configurable:true});")
        fallback = unsupported.new_page(); fallback.on('pageerror', lambda error: errors.append(str(error)))
        fallback.goto(origin+'/en/summarize-pdf/')
        fill_paste(fallback, 'A test document.')
        expect(fallback.get_by_role('button',name='Create summary',exact=True)).to_be_disabled()
        expect(fallback.locator('.ai-status')).to_contain_text('unavailable')
        fallback.screenshot(path='.playwright-mcp/ai-unavailable-mobile.png',full_page=True)
        print('PASS: missing API fallback and all four RU/EN pages at 320px')
        unsupported.close(); context.close(); browser.close()
        assert not errors, errors
        assert not external, external
        print('PASS: no uncaught browser errors or off-origin application requests')

if __name__ == '__main__':
    run()

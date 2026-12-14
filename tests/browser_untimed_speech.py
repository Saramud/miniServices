"""UI regression for real model text with missing timestamps; deterministic worker double."""
from contextlib import ExitStack
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import tempfile,threading,os
from playwright.sync_api import sync_playwright,expect
from browser_ai import QuietHandler,MOCKS

WORKER="""self.onmessage=({data})=>{self.postMessage({type:'status',stage:'speech',elapsed:0});self.postMessage({type:'done',cues:[{start:data.offset,end:data.offset+1,text:'Timed words'}],text:'Timed words. These words have no confirmed timestamp.'+'篇'.repeat(20),timingIncomplete:true,duration:data.duration,offset:data.offset});};"""
def run():
 with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory='dist')) as server,ExitStack() as cleanup,tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  channel=os.environ.get('MINISERVICES_BROWSER','chrome');browser=pw.firefox.launch() if channel=='firefox' else pw.webkit.launch() if channel=='webkit' else pw.chromium.launch(channel=channel)
  context=browser.new_context(locale='ru-RU', accept_downloads=True);context.add_init_script(MOCKS);page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));page.route('**/video-v-srt/worker.js',lambda route:route.fulfill(body=WORKER,content_type='text/javascript'))
  def download(name):
   with page.expect_download() as downloaded:page.locator('#downloadBtn').click(no_wait_after=True)
   target=Path(tmp)/name;downloaded.value.save_as(target);return target.read_text(encoding='utf-8')
  for path in ['/en/audio-to-text/','/en/video-to-srt/']:
   page.goto(origin+path);page.locator('#fileInput').set_input_files('tests/fixtures/stage3/english.wav');page.locator('#startBtn').click();expect(page.locator('#downloadBtn')).to_be_enabled(timeout=15000)
   expect(page.locator('#untimedTranscript')).to_be_visible();assert page.locator('#exportFormat').input_value()=='txt';assert page.locator('#exportFormat option[value="srt"]').is_disabled();assert page.locator('#exportFormat option[value="vtt"]').is_disabled();assert 'These words have no confirmed timestamp' in download('all.txt');assert page.locator('a').filter(has_text='Translate subtitles').is_hidden();assert page.locator('body').get_attribute('data-tool-state')=='partial-success'
   expect(page.locator('#transcriptQualityWarning')).to_be_visible();expect(page.locator('#resultBadge')).to_have_text('Needs review')
   assert '篇' not in page.locator('#untimedTranscript').input_value()
   assert '篇' not in download('clean.txt')
   manual='Edited text ' + '篇'*20
   page.locator('#untimedTranscript').fill(manual)
   assert download('manual.txt')==manual
   page.locator('#untimedTranscript').fill('Edited plain transcript 123');assert download('edited.txt')=='Edited plain transcript 123';expect(page.locator('#transcriptQualityWarning')).to_be_hidden()
   page.get_by_role('button',name='Create summary',exact=True).click();expect(page.locator('.ai-result textarea.ai-editor')).to_be_visible(timeout=10000)
   page.locator('#untimedTranscript').fill('Changed source');expect(page.locator('.ai-result textarea')).to_have_count(0)
   page.locator('#untimedTranscript').fill('');expect(page.locator('#downloadBtn')).to_be_disabled();page.locator('#untimedTranscript').fill('Restored text');expect(page.locator('#downloadBtn')).to_be_enabled()
   page.set_viewport_size({'width':320,'height':760});assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
  assert not errors,errors;print(f'PASS {channel} {browser.version}: incomplete timestamps preserve editable TXT and summaries; timed exports/handoff stay disabled; legacy and new routes');browser.close()
if __name__=='__main__':run()

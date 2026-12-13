"""Original bytes, SRT IDs and structural validation in real browser UI."""
from contextlib import ExitStack
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import os,tempfile,threading
from playwright.sync_api import sync_playwright,expect
from browser_ai import QuietHandler

SOURCE=b'\xef\xbb\xbf17\r\n00:00:01,234 --> 00:00:02,567\r\nHello\r\n\r\n42\r\n00:00:03,234 --> 00:00:04,567\r\nWorld\r\n'
def run():
 with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory='dist')) as server,ExitStack() as cleanup,tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  channel=os.environ.get('MINISERVICES_BROWSER','chrome');browser=pw.firefox.launch() if channel=='firefox' else pw.webkit.launch() if channel=='webkit' else pw.chromium.launch(channel=channel)
  page=browser.new_page(locale='ru-RU', accept_downloads=True);errors=[];external=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:external.append(r.url) if not r.url.startswith((origin,'blob:','data:')) else None)
  def download(button,name):
   with page.expect_download() as downloaded:page.locator(button).click(no_wait_after=True)
   target=Path(tmp)/name;downloaded.value.save_as(target);return target.read_bytes()
  def parse(text):return page.evaluate("async text=>{const{parseSubtitles}=await import('/shared/subtitles.js');return parseSubtitles(text).cues.map(({id,startMs,endMs,text})=>[id,startMs,endMs,text]);}",text)
  for route,invalid_message in [('/en/translate-subtitles/','Remove blank lines'),('/perevesti-subtitry/','Уберите пустые строки')]:
   page.goto(origin+route);page.locator('#fileInput').set_input_files({'name':'test.srt','mimeType':'application/x-subrip','buffer':SOURCE});expect(page.locator('[data-cue]')).to_have_count(2)
   assert download('#downloadOriginal','original.srt')==SOURCE
   editor=page.locator('[data-cue="0"]');editor.fill('First\n\nSecond');expect(editor).to_have_attribute('aria-invalid','true');expect(page.locator('#cueState0')).to_contain_text(invalid_message);expect(page.locator('#downloadBtn')).to_be_disabled();expect(page.locator('#continueSync')).to_be_hidden()
   assert download('#downloadOriginal','original-invalid.srt')==SOURCE
   editor.fill('First\nSecond');expect(page.locator('#downloadBtn')).to_be_enabled();result=parse(download('#downloadBtn','edited.srt').decode('utf-8'));original=parse(SOURCE.decode('utf-8-sig'));assert [row[:3] for row in result]==[row[:3] for row in original];assert result[0][3]=='First\nSecond';assert '[NOT TRANSLATED]' in result[1][3] or '[НЕ ПЕРЕВЕДЕНО]' in result[1][3]
   editor.fill('');expect(page.locator('#downloadBtn')).to_be_enabled();assert len(parse(download('#downloadBtn','empty-cue.srt').decode('utf-8')))==2
   assert download('#downloadOriginal','original-final.srt')==SOURCE
   page.set_viewport_size({'width':320,'height':760});assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
  assert not errors,errors;assert not external,external;print(f'PASS {channel} {browser.version}: original bytes, SRT IDs/times, blank-line validation, empty cue, RU/EN and 320 px');browser.close()
if __name__=='__main__':run()

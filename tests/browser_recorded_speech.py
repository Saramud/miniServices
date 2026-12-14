"""Actual Whisper on attributed recorded speech; no synthetic/native API doubles."""
from contextlib import ExitStack
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from time import perf_counter
import json,threading,hashlib,re
from playwright.sync_api import sync_playwright,expect
from browser_ai import QuietHandler

def run():
 fixtures=[('russian-word-derivation.wav','ru','23413b9c6f28daa10460ece8274d606ceb2d10e866ae8d4f41fbaa55862983e4'),('english-jfk.wav','en','98b789a511428a0782d07db8fa4aa559f3091a2284408b910581fb467ffa9677')]
 with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory='dist')) as server,ExitStack() as cleanup,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  browser=pw.chromium.launch(channel='chrome');page=browser.new_page(locale='ru-RU', accept_downloads=True);errors=[];external=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:external.append(r.url) if not r.url.startswith((origin,'blob:','data:')) else None)
  results=[]
  for name,language,sha256 in fixtures:
   fixture=Path('tests/fixtures/recorded-speech')/name;assert hashlib.sha256(fixture.read_bytes()).hexdigest()==sha256
   page.goto(origin+'/audio-v-tekst/');page.locator('#fileInput').set_input_files(fixture);page.locator(f'input[name="speechLanguage"][value="{language}"]').check();start=perf_counter();page.locator('#startBtn').click();expect(page.locator('#downloadBtn')).to_be_enabled(timeout=180000)
   with page.expect_download() as downloaded:page.locator('#downloadBtn').click(no_wait_after=True)
   text=Path(downloaded.value.path()).read_text(encoding='utf-8');assert len(text)>50 and '-->' not in text
   assert not re.search(r'([^\W\d_])\1{12,}',text),name
   if language=='ru':assert 'русском языке' in ' '.join(text.lower().split())
   if language=='en':assert all(phrase in text.lower().replace('\n',' ') for phrase in ['my fellow americans','your country','do for you'])
   results.append({'fixture':name,'language':language,'seconds':round(perf_counter()-start,3),'transcript':text,'untimed_fallback':page.locator('#untimedTranscript').is_visible(),'review_badge':page.locator('#resultBadge').inner_text()})
  report={'browser':browser.version,'real_recordings':True,'results':results,'accuracy_metrics':None,'reference_status':'No human-verified full references; pipeline/phrase checks are not accuracy acceptance.','page_errors':errors,'off_origin_page_requests':external}
  assert not errors,errors;assert not external,external;Path('.playwright-mcp/recorded-speech-evaluation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False,indent=2));browser.close()
if __name__=='__main__':run()

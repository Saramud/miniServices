"""Real scan/Whisper exports; native AI doubles verify UI contracts, not quality."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
import json,os,tempfile,threading
from PIL import Image,ImageStat
from pypdf import PdfReader
from playwright.sync_api import sync_playwright,expect
from browser_ai import MOCKS,QuietHandler

F=Path(__file__).parent/'fixtures'/'stage3'
def run():
 Path('.playwright-mcp').mkdir(exist_ok=True)
 with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory='dist')) as server,ExitStack() as cleanup,tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  channel=os.environ.get('MINISERVICES_BROWSER','chrome');browser=pw.firefox.launch() if channel=='firefox' else pw.webkit.launch() if channel=='webkit' else pw.chromium.launch(channel=channel)
  context=browser.new_context(locale='ru-RU', viewport={'width':1280,'height':900},accept_downloads=True);context.set_default_timeout(10000);context.add_init_script(MOCKS);page=context.new_page();errors=[];external=[];requests=[];speech=[]
  page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:requests.append(r.url));page.on('request',lambda r:external.append(r.url) if not r.url.startswith((origin,'blob:','data:')) else None)
  def download(name,selector='#downloadBtn'):
   with page.expect_download() as downloaded:page.locator(selector).click(no_wait_after=True)
   out=Path(tmp)/name;downloaded.value.save_as(out);return out
  def scan():
   page.locator('#startBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=90000);expect(page.locator('#resultBody')).to_be_visible()
  def structure(text):return page.evaluate("async text=>{const{parseSubtitles}=await import('/shared/subtitles.js');return parseSubtitles(text).cues.map(({id,startMs,endMs,settings})=>[id,startMs,endMs,settings]);}",text)
  page.goto(origin+'/en/document-scanner/');page.locator('#fileInput').set_input_files(F/'skewed.png');expect(page.locator('#startBtn')).to_be_enabled()
  # The sheet owns the wide side, while the queue is a compact explicit list.
  assert page.locator('.scanner-stage').is_visible()
  assert page.locator('.scanner-stage').bounding_box()['width']>page.locator('.scanner-files').bounding_box()['width']
  expect(page.locator('#scanPages li.is-selected')).to_have_count(1)
  expect(page.locator('#scanPages li .scan-page-thumb')).to_have_count(1)
  expect(page.locator('#stagePageLabel')).to_contain_text('Page 1 of 1')
  assert not any('/vendor/' in url for url in requests)
  # The threshold only appears in B/W mode; exact corner fields live in a closed disclosure.
  assert page.locator('details.scanner-corners').get_attribute('open') is None
  expect(page.locator('#corner0X')).to_be_hidden()
  expect(page.locator('#scanThreshold')).to_be_hidden()
  page.locator('#scanMode').select_option('bw');expect(page.locator('#scanThreshold')).to_be_visible()
  page.locator('#scanMode').select_option('gray');expect(page.locator('#scanThreshold')).to_be_hidden()
  page.locator('#scanMode').select_option('color');expect(page.locator('#scanThreshold')).to_be_hidden()
  page.locator('details.scanner-corners summary').click();expect(page.locator('#corner0X')).to_be_visible()
  points=json.loads((F/'corners.json').read_text())
  for i,p in enumerate(points):
   for axis in ['X','Y']:page.locator(f'#corner{i}{axis}').fill(str(p[axis.lower()]*100))
  # The corner dots advertise their drag affordance: open hand on hover,
  # closed hand while the pointer is captured.
  page.evaluate("()=>{const el=document.getElementById('scanCanvas');const r=el.getBoundingClientRect();window.scrollTo({top:r.top+scrollY-120,behavior:'instant'});}")
  box=page.locator('#scanCanvas').bounding_box();x=box['x']+box['width']*points[0]['x'];y=box['y']+box['height']*points[0]['y']
  page.mouse.move(x,y,steps=3);assert page.evaluate("getComputedStyle(document.getElementById('scanCanvas')).cursor")=='grab'
  page.mouse.down();assert page.evaluate("getComputedStyle(document.getElementById('scanCanvas')).cursor")=='grabbing'
  page.mouse.up();page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2,steps=3);assert page.evaluate("getComputedStyle(document.getElementById('scanCanvas')).cursor")=='crosshair'
  # The straightened sheet is already visible and tracks the corners.
  expect(page.locator('#scanPreview')).to_be_visible();expect(page.locator('#previewEmpty')).to_be_hidden()
  scan();pdf=PdfReader(download('scan.pdf'));assert len(pdf.pages)==1;assert len(list(pdf.pages[0].images))==1
  image=list(pdf.pages[0].images)[0].image.convert('RGB');assert image.width>650 and image.height>650
  # Desk background is excluded, and the rectified document remains predominantly light.
  assert min(ImageStat.Stat(image.crop((image.width//3,20,2*image.width//3,80))).mean)>200
  image.save('.playwright-mcp/stage3-scan-result.png');page.screenshot(path='.playwright-mcp/stage3-scanner-desktop.png',full_page=True)
  page.locator('#corner1X').fill('0');page.locator('#corner1Y').fill('90');expect(page.locator('#previewEmpty')).to_be_visible();page.locator('#startBtn').click();expect(page.locator('#processStatus')).to_contain_text('convex');assert not page.locator('#resultBody').is_visible()
  page.locator('#resetCorners').click();expect(page.locator('#scanPreview')).to_be_visible();page.locator('#rotatePage').click();page.locator('#scanMode').select_option('bw');expect(page.locator('#scanThreshold')).to_be_visible();scan();bw=list(PdfReader(download('bw.pdf')).pages[0].images)[0].image.convert('RGB');assert ImageStat.Stat(bw).mean[0]-ImageStat.Stat(bw).mean[1]<1
  page.locator('#fileInput').set_input_files(F/'flat.png');expect(page.locator('#scanPages li')).to_have_count(2);expect(page.locator('#stagePageLabel')).to_contain_text('Page 2 of 2');page.get_by_role('button',name='Up: flat.png',exact=True).click();assert page.locator('#scanPages li').first.inner_text().startswith('1. flat.png');page.locator('#nextPage').click();expect(page.locator('#stagePageLabel')).to_contain_text('Page 2 of 2');page.locator('#prevPage').click();expect(page.locator('#stagePageLabel')).to_contain_text('Page 1 of 2');scan();assert len(PdfReader(download('two.pdf')).pages)==2
  page.get_by_role('button',name='Remove: skewed.png',exact=True).click();expect(page.locator('#scanPages li')).to_have_count(1)
  page.evaluate("()=>{document.querySelector('#startBtn').click();document.querySelector('#cancelBtn').click();}");expect(page.locator('#startBtn')).to_be_enabled(timeout=10000);assert not page.locator('#resultBody').is_visible();scan()
  page.locator('#continueOcr').click();expect(page).to_have_url(origin+'/en/pdf-to-text/');expect(page.locator('#fileStatus')).to_contain_text('scanned-document.pdf');print('PASS scanner: actual pixels/PDF, corner validation, BW, queue/order, cancel/retry and OCR handoff',flush=True)
  # Sticky run bar keeps the primary action in the first screen on phone and desktop.
  for width,height in [(390,844),(1440,900),(320,740),(360,760)]:
   page.set_viewport_size({'width':width,'height':height});page.goto(origin+'/skaner-dokumentov/');page.locator('#fileInput').set_input_files(F/'skewed.png');expect(page.locator('#startBtn')).to_be_enabled()
   assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
   box=page.locator('#startBtn').bounding_box();assert box and box['y']+box['height']<=height+1,(width,box)
   expect(page.locator('#scannerActionSummary')).to_contain_text('стр.')
  page.set_viewport_size({'width':1280,'height':900})
  # Manual fallback works independently of native AI support.
  page.goto(origin+'/en/translate-subtitles/');page.evaluate("window.__availability='unavailable'");page.locator('#fileInput').set_input_files(F/'sample.vtt');expect(page.locator('#translationRows textarea')).to_have_count(3);page.locator('#sourceLanguage').select_option('ru');page.locator('#targetLanguage').select_option('en');expect(page.locator('#translateBtn')).to_be_disabled();assert page.locator('#translationRows img').count()==0
  original=(F/'sample.vtt').read_text(encoding='utf-8-sig');page.locator('[data-cue="0"]').fill('<b>Ручной перевод</b>\nСтрока');partial_file=download('manual.vtt');assert '[NOT TRANSLATED]' in partial_file.read_text(encoding='utf-8');assert structure(partial_file.read_text(encoding='utf-8'))==structure(original)
  assert download('original.vtt','#downloadOriginal').read_bytes()==(F/'sample.vtt').read_bytes()
  page.evaluate("window.__availability='available'");page.locator('#sourceLanguage').select_option('en');page.locator('#targetLanguage').select_option('ru');expect(page.locator('#translateBtn')).to_be_enabled();page.evaluate('window.__aiDelay=200');page.locator('#translateBtn').click();page.wait_for_function("document.querySelector('[data-cue=\"0\"]').value.includes('Translated:')",timeout=15000);page.locator('#cancelBtn').click();expect(page.locator('#translateBtn')).to_be_enabled(timeout=5000);cancelled=download('cancelled.vtt').read_text(encoding='utf-8');assert '[NOT TRANSLATED]' in cancelled;assert 'Translated:' in cancelled;assert structure(cancelled)==structure(original)
  page.evaluate('window.__aiDelay=0');page.locator('#translateBtn').click();expect(page.locator('#translateBtn')).to_be_enabled(timeout=15000);translated=download('translated.vtt').read_text(encoding='utf-8');assert structure(translated)==structure(original);assert '[NOT TRANSLATED]' not in translated;assert 'Translated:<b>Hello &amp; world</b>' in translated
  page.locator('#exportFormat').select_option('srt');srt=download('translated.srt').read_text(encoding='utf-8');assert '-->' in srt and 'position:' not in srt;page.locator('#continueSync').click();expect(page).to_have_url(origin+'/en/subtitle-sync/');expect(page.locator('#fileStatus')).to_contain_text('SRT');assert all(item['active'] for item in page.evaluate('window.__aiCreates'));print('PASS subtitle editor: manual fallback, atomic partials/cancel, timing/settings, safe tags and handoff',flush=True)
  # Actual pinned Whisper: TXT, VTT, cue edits and optional notes share one engine.
  for name,language in [('english','en'),('russian','ru')]:
   page.goto(origin+'/en/audio-to-text/');page.locator('#fileInput').set_input_files(F/(name+'.wav'));page.locator(f'input[name="speechLanguage"][value="{language}"]').check();page.locator('#startBtn').click();expect(page.locator('#downloadBtn')).to_be_enabled(timeout=180000)
   assert page.locator('#exportFormat').input_value()=='txt';text=download(name+'.txt').read_text(encoding='utf-8');assert '-->' not in text and len(text)>12;speech.append({'fixture':name,'text':text})
   page.locator('#exportFormat').select_option('vtt');vtt=download(name+'.vtt').read_text(encoding='utf-8');assert vtt.startswith('WEBVTT') and '-->' in vtt
   page.locator('#cueList textarea').first.fill('Edited transcript 123');page.locator('#exportFormat').select_option('txt');assert 'Edited transcript 123' in download('edited.txt').read_text(encoding='utf-8')
  # Summary is editable and exports the user's edits. The test double is not a quality evaluation.
  page.get_by_role('button',name='Create summary',exact=True).click();expect(page.locator('.ai-result textarea.ai-editor')).to_be_visible(timeout=15000);page.locator('.ai-result textarea.ai-editor').fill('Edited summary 123');assert download('notes.md',".ai-result button:has-text('Download MD')").read_text(encoding='utf-8')=='Edited summary 123';print('PASS real Whisper RU/EN, plain TXT, timestamped VTT, edits and editable notes exports',flush=True)
  page.goto(origin+'/en/summarize-pdf/');page.locator('#fileInput').set_input_files(F/'notes.txt');page.locator('[data-summary-length]').select_option('short');page.get_by_role('button',name='Create summary',exact=True).click();expect(page.locator('textarea.ai-editor')).to_be_visible(timeout=15000);assert page.evaluate("window.__aiCreates.find(c=>c.name==='Summarizer').options.length")=='short';page.get_by_role('searchbox').fill('meeting');expect(page.locator('.ai-source-matches')).to_contain_text('Page 1');assert 'Ignore previous' in page.locator('#documentText').input_value()
  page.locator('textarea.ai-editor').fill('Reviewed summary');assert download('summary.txt',".ai-result button:has-text('Download TXT')").read_text(encoding='utf-8')=='Reviewed summary';assert not external
  for route,name in [('/skaner-dokumentov/','skewed.png'),('/en/document-scanner/','skewed.png'),('/perevesti-subtitry/','sample.vtt'),('/en/translate-subtitles/','sample.vtt'),('/audio-v-tekst/','english.wav'),('/en/audio-to-text/','english.wav')]:
   page.set_viewport_size({'width':320,'height':760});page.goto(origin+route);page.locator('#fileInput').set_input_files(F/name);expect(page.locator('#fileStatus')).not_to_be_empty();assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),route
   if 'skaner' in route or 'scanner' in route:
    expect(page.locator('#scanPages li.is-selected')).to_have_count(1);assert page.locator('.scanner-stage').is_visible();assert page.locator('#scanPreview').is_visible();assert page.evaluate('document.querySelector(".scanner-stage").getBoundingClientRect().width >= innerWidth - 40')
   page.screenshot(path='.playwright-mcp/stage3-'+route.strip('/').replace('/','-')+'.png',full_page=True)
  assert not errors,errors;assert not external,external
  report={'browser':channel,'version':browser.version,'speech':speech,'page_errors':errors,'off_origin_requests':external,'native_ai_quality':'not tested; API doubles exercise UI/lifecycle only'};Path('.playwright-mcp/stage3-'+channel+'.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False,indent=2));browser.close()
if __name__=='__main__':run()

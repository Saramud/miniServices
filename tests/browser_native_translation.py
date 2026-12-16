"""Opt-in real Chrome Translator evaluation; downloads a browser-owned language pack."""
from contextlib import ExitStack
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from time import monotonic
import json,threading,os
from playwright.sync_api import sync_playwright,expect
from browser_ai import QuietHandler

SOURCE='''WEBVTT controlled evaluation

intro
00:00:01.234 --> 00:00:06.567 align:start position:20%
Hello, Anna. The meeting starts at ten.

numbers
00:00:07.234 --> 00:00:13.567
The document contains 12 pages and costs 250 rubles.

negation
00:00:14.234 --> 00:00:21.567
Do not approve the payment. We need to check the contract first.
'''
SOURCE_RU=SOURCE.replace('Hello, Anna. The meeting starts at ten.','Здравствуйте, Анна. Встреча начинается в десять.').replace('The document contains 12 pages and costs 250 rubles.','Документ содержит 12 страниц и стоит 250 рублей.').replace('Do not approve the payment. We need to check the contract first.','Не одобряйте оплату. Сначала нужно проверить договор.')

def check_markup(page):
    """Check the downloaded file independently of the site's own VTT parser."""
    header = 'WEBVTT\n\nSTYLE\n::cue(.green) {color:lime;}\n\nREGION\nid:bottom\nwidth:80%\n\nNOTE editor\n\n'
    timing = 'intro\n00:00:01.234 --> 00:00:06.567 region:bottom align:start\n'
    second = 'tickets\n00:00:07.234 --> 00:00:13.567\n'
    source = (header + timing + 'Please turn <i>off</i> the light.\nDo <b>not</b> share this link.\n\n'
              + second + 'We need <b><i>two</i></b> tickets. See section ⟦0⟧.\n')
    page.locator('#sourceLanguage').select_option('en')
    page.locator('#targetLanguage').select_option('ru')
    page.locator('#fileInput').set_input_files({'name': 'markup.vtt', 'mimeType': 'text/vtt', 'buffer': source.encode()})
    expect(page.locator('[data-cue]')).to_have_count(2)
    page.locator('#translateBtn').click()
    expect(page.locator('#processStatus')).to_contain_text('Translation ready.', timeout=60000)

    def download():
        with page.expect_download() as result:
            page.locator('#downloadBtn').click(no_wait_after=True)
        return Path(result.value.path()).read_text(encoding='utf-8-sig')

    output = download()
    assert output.startswith(header + timing) and second in output, output
    assert all(tag in output for tag in ['<i>', '</i>', '<b>', '</b>', '<b><i>', '</i></b>', '⟦0⟧']), output
    assert '<b></b>' not in output and 'выключите <i>выключите' not in output.lower(), output
    page.locator('#continueSync').click()
    page.locator('#shiftSeconds').fill('1.5')
    expect(page.locator('#tableBody li').first).to_contain_text('00:00:02.734')
    shifted = output.replace('01.234 --> 00:00:06.567', '02.734 --> 00:00:08.067')
    shifted = shifted.replace('07.234 --> 00:00:13.567', '08.734 --> 00:00:15.067')
    assert download() == shifted
    return output


def run():
 Path('.playwright-mcp').mkdir(exist_ok=True)
 with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory='dist')) as server,ExitStack() as cleanup,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  # Restore normal Chrome component downloads; do not enable AI feature flags.
  # Playwright's default download blockers make first-run model tests inconclusive.
  removed_defaults=['--disable-component-update','--disable-background-networking','--disable-field-trial-config']
  context=pw.chromium.launch_persistent_context(str(Path('.playwright-mcp/native-translation-profile').resolve()),channel='chrome',headless=True,accept_downloads=True,ignore_default_args=removed_defaults)
  page=context.new_page();errors=[];external=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:external.append(r.url) if not r.url.startswith((origin,'blob:','data:')) else None)
  page.goto(origin+'/en/translate-subtitles/');page.locator('#fileInput').set_input_files({'name':'evaluation.vtt','mimeType':'text/vtt','buffer':SOURCE.encode('utf-8')})
  availability=page.evaluate("async()=>typeof Translator==='function'?await Translator.availability({sourceLanguage:'en',targetLanguage:'ru'}):'unavailable'")
  report={'browser':context.browser.version,'availability':availability,'native_api':True,'ai_feature_flags_enabled':False,'automation_defaults_removed':removed_defaults,'source':SOURCE,'page_errors':errors,'off_origin_page_requests':external}
  if availability=='unavailable':
   report['outcome']='unavailable';Path('.playwright-mcp/native-translation-evaluation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False,indent=2));context.close();return
  expect(page.locator('#translateBtn')).to_be_enabled(timeout=10000);page.locator('#translateBtn').click();start=monotonic();last=''
  while monotonic()-start<float(os.environ.get('MINISERVICES_NATIVE_TIMEOUT','600')):
   status=page.locator('#processStatus').inner_text()
   if status!=last:print(status,flush=True);last=status
   if page.locator('#cancelBtn').is_hidden():break
   page.wait_for_timeout(1000)
  if page.locator('#cancelBtn').is_visible():page.locator('#cancelBtn').click();report['outcome']='download-or-translation-timeout'
  elif 'Translation ready.' in page.locator('#processStatus').inner_text():
   report['outcome']='translated';report['translation']=[item.input_value() for item in page.locator('[data-cue]').all()]
   assert all(report['translation']);assert '12' in report['translation'][1] and '250' in report['translation'][1];assert 'не' in report['translation'][2].lower()
   with page.expect_download() as downloaded:page.locator('#downloadBtn').click(no_wait_after=True)
   target=Path('.playwright-mcp/native-translation.vtt');downloaded.value.save_as(target)
   def structure(text):return page.evaluate("async text=>{const{parseSubtitles}=await import('/shared/subtitles.js');return parseSubtitles(text).cues.map(({id,startMs,endMs,settings})=>[id,startMs,endMs,settings]);}",text)
   assert structure(target.read_text(encoding='utf-8'))==structure(SOURCE)
  else:report['outcome']='native-translation-failed'
  report['seconds']=round(monotonic()-start,3);report['status']=page.locator('#processStatus').inner_text()
  if report['outcome']=='translated':
   page.locator('#sourceLanguage').select_option('ru');page.locator('#targetLanguage').select_option('en');page.locator('#fileInput').set_input_files({'name':'evaluation-ru.vtt','mimeType':'text/vtt','buffer':SOURCE_RU.encode('utf-8')});expect(page.locator('#translateBtn')).to_be_enabled(timeout=10000);page.locator('#translateBtn').click();reverse_start=monotonic();last=''
   while monotonic()-reverse_start<float(os.environ.get('MINISERVICES_NATIVE_TIMEOUT','600')):
    status=page.locator('#processStatus').inner_text()
    if status!=last:print('RU→EN: '+status,flush=True);last=status
    if page.locator('#cancelBtn').is_hidden():break
    page.wait_for_timeout(1000)
   reverse={'source':SOURCE_RU,'seconds':round(monotonic()-reverse_start,3)}
   if page.locator('#cancelBtn').is_visible():page.locator('#cancelBtn').click();reverse['outcome']='download-or-translation-timeout'
   elif 'Translation ready.' in page.locator('#processStatus').inner_text():
    reverse['outcome']='translated';reverse['translation']=[item.input_value() for item in page.locator('[data-cue]').all()];assert '12' in reverse['translation'][1] and '250' in reverse['translation'][1]
    with page.expect_download() as downloaded:page.locator('#downloadBtn').click(no_wait_after=True)
    target=Path('.playwright-mcp/native-translation-reverse.vtt');downloaded.value.save_as(target);assert structure(target.read_text(encoding='utf-8'))==structure(SOURCE_RU)
   else:reverse['outcome']='native-translation-failed'
   reverse['status']=page.locator('#processStatus').inner_text();report['reverse']=reverse
   if reverse['outcome']=='translated':
    report['markup_and_sync']=check_markup(page)
  assert not errors,errors;assert not external,external
  Path('.playwright-mcp/native-translation-evaluation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False,indent=2));context.close()
if __name__=='__main__':run()

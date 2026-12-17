"""Exercise actual local OCR/ONNX weights and inspect exported TXT/JPEG/PDF bytes."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from time import perf_counter
import json,os,re,tempfile,threading
from PIL import Image,ImageChops
from pypdf import PdfReader
from playwright.sync_api import sync_playwright,expect

FIXTURES=Path(__file__).parent/'fixtures'/'vision'
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
 def copyfile(self,source,outputfile):
  try:super().copyfile(source,outputfile)
  except (ConnectionAbortedError,ConnectionResetError,BrokenPipeError):pass

def run():
 Path('.playwright-mcp').mkdir(exist_ok=True)
 with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory='dist')) as server,ExitStack() as cleanup,tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  channel=os.environ.get('MINISERVICES_BROWSER','chrome');browser=pw.firefox.launch() if channel=='firefox' else pw.webkit.launch() if channel=='webkit' else pw.chromium.launch(channel=channel)
  context=browser.new_context(locale='ru-RU', viewport={'width':1280,'height':900},accept_downloads=True);page=context.new_page();errors=[];external=[];requests=[];timings=[];metrics=[];quality=[]
  page.on('pageerror',lambda error:errors.append(str(error)))
  page.on('request',lambda r:requests.append(r.url))
  page.on('request',lambda r:external.append(r.url) if not r.url.startswith((origin,'blob:','data:')) else None)
  def open_tool(route,name):
   requests.clear();page.goto(origin+route);page.locator('#fileInput').set_input_files(FIXTURES/name);expect(page.locator('#startBtn')).to_be_enabled()
   assert not any('/vendor/' in url for url in requests),'engine loaded before Start'
  def process(label):
   before=perf_counter();page.locator('#startBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=180000)
   assert page.locator('#resultBody').is_visible(),page.locator('#processStatus').inner_text();timings.append({'task':label,'seconds':round(perf_counter()-before,3)})
  def download(name,button='#downloadBtn'):
   with page.expect_download() as downloaded:page.locator(button).click(no_wait_after=True)
   path=Path(tmp)/name;downloaded.value.save_as(path);return path
  expected=json.loads((FIXTURES/'expected.json').read_text(encoding='utf-8'))
  for name,language in [('english','eng'),('russian','rus'),('mixed','rus+eng'),('long-word','eng'),('low-contrast','rus+eng'),('rotated','rus'),('blank','rus+eng')]:
   open_tool('/en/image-to-text/',name+'.png');page.locator(f'[data-setting="ocrLanguage"] button[value="{language}"]').click()
   if name=='rotated':page.locator('[data-setting="rotation"] button[value="90"]').click()
   process('ocr-'+name);text=page.locator('#textResult').input_value()
   # Whitespace-normalized metrics avoid counting the engine's blank paragraph lines as character errors.
   normalized=' '.join(text.split());reference=' '.join(expected[name].split())
   cer,wer=page.evaluate("async({reference,actual})=>{const {textErrorRate}=await import('/shared/ocr.js');return [textErrorRate(reference,actual),textErrorRate(reference,actual,true)];}",{'reference':reference,'actual':normalized})
   metrics.append({'fixture':name,'cer':cer,'wer':wer,'actual':text})
   assert cer<.22,(name,cer,text)
   if name=='blank':assert text.strip()==''
   assert download(name+'.txt').read_text(encoding='utf-8')==text
   page.locator('#textResult').fill('Edited text\nИсправлено 123');assert download('edited.txt').read_text(encoding='utf-8')=='Edited text\nИсправлено 123'
  # Cancel while models/languages are loading, then reuse the tab.
  open_tool('/en/image-to-text/','english.png');page.locator('#startBtn').click();page.locator('#cancelBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=10000);assert not page.locator('#resultBody').is_visible();process('ocr-after-cancel')
  # PDF text layer is retained once; scan gets OCR; page markers preserve provenance.
  open_tool('/en/pdf-to-text/','mixed.pdf');process('pdf-mixed');text=page.locator('#textResult').input_value()
  assert text.count('Text layer first 12345')==1;assert '[Page 1 · text layer]' in text;assert '[Page 2 · OCR]' in text;assert '[Page 3 · OCR]' in text;assert 'Документы готовы к печати' in text
  assert download('mixed.txt').read_text(encoding='utf-8')==text
  page.locator('#pageRange').fill('1');page.locator('#pageRange').dispatch_event('change');requests.clear();process('pdf-text-only');assert not any('vision/ocr' in url for url in requests);assert 'Page 2' not in page.locator('#textResult').input_value()
  page.locator('.advanced > summary').click();page.locator('#forceOcr').check();process('pdf-forced-ocr');assert '[Page 1 · OCR]' in page.locator('#textResult').input_value();assert 'Text layer first 12345' in page.locator('#textResult').input_value()
  page.locator('#pageRange').fill('2-1');page.locator('#pageRange').dispatch_event('change');page.locator('#startBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=15000);assert not page.locator('#resultBody').is_visible()
  open_tool('/en/pdf-to-text/','password.pdf');page.locator('#startBtn').click();expect(page.locator('#processStatus')).to_contain_text('password',timeout=15000);assert not page.locator('#resultBody').is_visible()
  page.locator('.advanced').evaluate('(e)=>e.open=true');page.locator('#pdfPassword').fill('localpass');page.locator('#pageRange').fill('1');process('pdf-password');assert 'Text layer first' in page.locator('#textResult').input_value();assert page.locator('#pdfPassword').input_value()==''
  open_tool('/en/pdf-to-text/','restricted.pdf');page.locator('#startBtn').click();expect(page.locator('#processStatus')).to_contain_text('restricts copying',timeout=15000);assert not page.locator('#resultBody').is_visible()
  if channel=='chrome':
   open_tool('/en/pdf-to-text/','21-scans.pdf');process('pdf-ocr-limit');text=page.locator('#textResult').input_value();assert 'Page 21: skipped — 20 OCR page limit' in text;assert text.count('· OCR]')==20;assert 'Partial result' in page.locator('#processStatus').inner_text()
  # Compare BOTH actual models on each fixed image, inspect alpha and dimensions.
  for name,mask_name in [('product','product-mask.png'),('grace-hopper','portrait-mask.png')]:
   for model in ['u2netp','modnet']:
    open_tool('/en/remove-background/',name+('.jpg' if name=='grace-hopper' else '.png'));page.locator(f'[data-setting="backgroundMode"] button[value="{model}"]').click();process(name+'-'+model)
    output=download(name+'-'+model+'.png');im=Image.open(output);assert im.mode=='RGBA';assert im.size==Image.open(FIXTURES/(name+('.jpg' if name=='grace-hopper' else '.png'))).size
    alpha=im.getchannel('A');assert alpha.getextrema()[0]<10 and alpha.getextrema()[1]>245
    actual=alpha.point(lambda x:255 if x>=128 else 0);reference=Image.open(FIXTURES/mask_name);intersection=sum(ImageChops.multiply(actual,reference).get_flattened_data())/255;union=sum(ImageChops.lighter(actual,reference).get_flattened_data())/255
    assert intersection/union>.85,(name,model,intersection/union)
    quality.append({'fixture':name,'model':model,'coarse_iou':intersection/union})
    Path('.playwright-mcp').joinpath(name+'-'+model+'.png').write_bytes(output.read_bytes())
  # Exact source alpha is preserved. Export formats are genuine, solid background is opaque.
  with Image.open(FIXTURES/'grace-hopper.jpg') as im:
   im=im.convert('RGBA');im.putalpha(128);alpha_input=Path(tmp)/'alpha.png';im.save(alpha_input)
   large=im.resize((2400,2812));large_path=Path(tmp)/'large.png';large.save(large_path)
  page.goto(origin+'/en/remove-background/');page.locator('#fileInput').set_input_files(alpha_input);process('preserve-alpha');im=Image.open(download('alpha-output.png'));assert im.getchannel('A').getextrema()[1]<=128
  page.locator('#solidBackground').check();process('background-solid');out=download('solid.png');assert out.read_bytes()[:8]==b'\x89PNG\r\n\x1a\n';assert Image.open(out).convert('RGBA').getchannel('A').getextrema()==(255,255)
  page.locator('#fileInput').set_input_files(large_path);process('background-downscale');assert max(Image.open(download('reduced.png')).size)==2000
  page.locator('#startBtn').click();page.locator('#cancelBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=10000);assert not page.locator('#resultBody').is_visible();process('background-after-cancel')
  # Manual ID cropping needs no engine/model, JPEG pixels and PDF geometry are exact.
  open_tool('/en/id-photo-maker/','grace-hopper.jpg');requests.clear();process('id-manual');assert not any('/vendor/' in url for url in requests)
  jpg=download('id.jpg');assert Image.open(jpg).size==(413,531);assert jpg.read_bytes()[:3]==b'\xff\xd8\xff'
  pdf_path=download('sheet.pdf','#downloadSheet');pdf=PdfReader(pdf_path);assert len(pdf.pages)==1;p=pdf.pages[0];assert abs(float(p.mediabox.width)-210*72/25.4)<.002;assert abs(float(p.mediabox.height)-297*72/25.4)<.002
  content=p.get_contents().get_data().decode('ascii');placements=re.findall(r'q ([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm /Photo Do Q',content);assert len(placements)==6
  for w,h,x,y in placements:assert abs(float(w)-35*72/25.4)<.002 and abs(float(h)-45*72/25.4)<.002
  assert '28.346 28.346 28.346 28.346 re S' in content
  assert len(list(p.images))==1;assert list(p.images)[0].image.size==(413,531)
  page.locator('[data-setting="sizePreset"] button[value="50x50"]').click();page.locator('details:has(#dpi) summary').click();page.locator('#dpi').select_option('600');page.locator('details:has(#cropWidth) summary').click();page.locator('#cropWidth').fill('200');page.locator('#cropWidth').dispatch_event('change');process('id-square');assert Image.open(download('square.jpg')).size==(1181,1181)
  # Pointer and numeric crop change the same frame; rotation works on a landscape image.
  before=page.locator('#cropX').input_value()
  canvas=page.locator('#cropCanvas')
  # Downloading the previous result can leave the canvas center outside the viewport.
  canvas.hover()
  box=canvas.bounding_box()
  page.mouse.down()
  page.mouse.move(box['x']+box['width']/2+20,box['y']+box['height']/2)
  page.mouse.up()
  assert page.locator('#cropX').input_value()!=before
  page.locator('[data-setting="rotation"] button[value="90"]').click();process('id-rotated');assert Image.open(download('rotated-id.jpg')).size==(1181,1181)
  # Live same-tab handoff binds the shared entry module on each real route.
  open_tool('/en/image-to-text/','english.png');page.locator('#cropLink').click();expect(page).to_have_url(origin+'/en/crop-image/');expect(page.locator('#fileStatus')).to_contain_text('1400 × 600')
  open_tool('/en/remove-background/','grace-hopper.jpg');process('background-for-handoff');page.locator('#continueLink').click();expect(page).to_have_url(origin+'/en/id-photo-maker/');expect(page.locator('#fileStatus')).to_contain_text('cutout.png');process('id-from-background')
  assert '?' not in page.url,'file data must not enter the URL'
  # Mobile and keyboard paths on both locales, including long edited text.
  for route,name in [('/raspoznat-tekst-s-foto/','mixed.png'),('/en/image-to-text/','mixed.png'),('/pdf-v-tekst/','mixed.pdf'),('/en/pdf-to-text/','mixed.pdf'),('/udalit-fon/','product.png'),('/en/remove-background/','product.png'),('/foto-na-dokumenty/','grace-hopper.jpg'),('/en/id-photo-maker/','grace-hopper.jpg')]:
   page.set_viewport_size({'width':320,'height':760});open_tool(route,name);assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),route
   if page.locator('#backgroundColor').count():
    color = page.locator('#backgroundColor')
    expect(color).to_have_value('#ffffff')
    assert color.evaluate('el => el.clientHeight - parseFloat(getComputedStyle(el).paddingBlockStart) - parseFloat(getComputedStyle(el).paddingBlockEnd) >= 32'), route
    color.fill('#2451cc')
    if color.evaluate("el => el.type === 'color'"):
     expect(page.locator('.color-value')).to_have_text('#2451CC')
    else:
     assert 'rgb(36, 81, 204)' in color.evaluate('el => getComputedStyle(el).backgroundImage')
   page.locator('#startBtn').focus();assert page.locator('#startBtn').evaluate('(e)=>e.matches(":focus-visible")');page.screenshot(path=f'.playwright-mcp/vision-{route.strip("/").replace("/","-")}.png',full_page=True)
  assert not external,external;assert not errors,errors
  report={'browser':channel,'version':browser.version,'ocr':metrics,'background':quality,'timings':timings,'external_requests':external,'page_errors':errors}
  Path(f'.playwright-mcp/vision-{channel}.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False,indent=2));browser.close()
if __name__=='__main__':run()

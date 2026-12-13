"""True Unicode OCR layer: real Tesseract, PDF text extraction and visual parity."""
from contextlib import ExitStack
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import json,os,tempfile,threading
from PIL import Image,ImageChops,ImageStat
import pypdfium2 as pdfium
from pypdf import PdfReader
from playwright.sync_api import sync_playwright,expect
from browser_ai import QuietHandler

def render(path):
 doc=pdfium.PdfDocument(path);page=doc[0];bitmap=page.render(scale=1);image=bitmap.to_pil().convert('RGB');bitmap.close();page.close();doc.close();return image
def run():
 with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory='dist')) as server,ExitStack() as cleanup,tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
  threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown);origin=f'http://127.0.0.1:{server.server_port}'
  channel=os.environ.get('MINISERVICES_BROWSER','chrome');browser=pw.firefox.launch() if channel=='firefox' else pw.webkit.launch() if channel=='webkit' else pw.chromium.launch(channel=channel)
  page=browser.new_page(locale='ru-RU', accept_downloads=True);errors=[];external=[];requests=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:requests.append(r.url));page.on('request',lambda r:external.append(r.url) if not r.url.startswith((origin,'blob:','data:')) else None)
  def download(name):
   with page.expect_download() as downloaded:page.locator('#downloadBtn').click(no_wait_after=True)
   target=Path(tmp)/name;downloaded.value.save_as(target);return target
  def process():
   page.locator('#startBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=180000);expect(page.locator('#resultBody')).to_be_visible()
  source=Path('tests/fixtures/stage3/flat.png');page.goto(origin+'/en/document-scanner/');page.locator('#fileInput').set_input_files(source);expect(page.locator('#startBtn')).to_be_enabled();assert not any('/vendor/' in url for url in requests)
  process();raster=download('raster.pdf');assert not (PdfReader(raster).pages[0].extract_text() or '').strip();assert not any('/vision/ocr/' in url or '/searchable-pdf/' in url for url in requests)
  page.locator('details.advanced > summary').click();page.locator('#searchablePdf').check();process();searchable=download('searchable.pdf');pdf=PdfReader(searchable);text=pdf.pages[0].extract_text();assert 'LOCAL DOCUMENT' in text;assert 'Документы' in text and 'готовы' in text;assert b'3 Tr' in pdf.pages[0].get_contents().get_data()
  fonts=[font.get_object() for font in pdf.pages[0]['/Resources']['/Font'].values()];assert any('/ToUnicode' in font for font in fonts);assert any('/FontFile2' in font['/DescendantFonts'][0].get_object()['/FontDescriptor'].get_object() for font in fonts)
  a,b=render(raster),render(searchable);assert a.size==b.size;difference=max(ImageStat.Stat(ImageChops.difference(a,b)).mean);assert difference<.25,difference
  Path('.playwright-mcp/searchable-pdf-render.pdf').write_bytes(searchable.read_bytes());b.save('.playwright-mcp/searchable-pdf-page.png')
  # Every glyph's text matrix belongs inside the same A4 image placement.
  positions=[]
  def visitor(value,cm,tm,font,size):
   if value.strip():positions.append((value,tm[4],tm[5],size))
  pdf.pages[0].extract_text(visitor_text=visitor)
  assert positions and all(0<=x<float(pdf.pages[0].mediabox.width) and 0<=y<float(pdf.pages[0].mediabox.height) and size>0 for _,x,y,size in positions)
  # Search/copy goes through the normal text layer, without another OCR pass.
  page.locator('#continueOcr').click();expect(page).to_have_url(origin+'/en/pdf-to-text/');expect(page.locator('#startBtn')).to_be_enabled();requests.clear();page.locator('#startBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=30000);expect(page.locator('#textResult')).to_have_value(__import__('re').compile(r'.*Page 1 · text layer.*Документы.*',__import__('re').S));assert not any('/vision/ocr/' in url for url in requests)
  # Rotated input, corrected manually, retains Cyrillic in the right page order.
  rotated=Path(tmp)/'rotated.png';Image.open(source).transpose(Image.Transpose.ROTATE_270).save(rotated)
  page.goto(origin+'/skaner-dokumentov/');page.locator('#fileInput').set_input_files([source,rotated]);expect(page.locator('#scanPages li')).to_have_count(2);page.locator('#scanPages li').nth(1).locator('button').first.click()
  for _ in range(3):page.locator('#rotatePage').click();expect(page.locator('#startBtn')).to_be_enabled()
  page.locator('details.advanced > summary').click();page.locator('#searchablePdf').check();process();multi=PdfReader(download('two-searchable.pdf'));assert len(multi.pages)==2
  for item in multi.pages:assert 'Документы' in item.extract_text();assert 'LOCAL DOCUMENT' in item.extract_text()
  # An unavailable font cannot yield a misleading successful searchable file.
  page.route('**/NotoSans-Regular.ttf',lambda route:route.abort());page.locator('#startBtn').click();expect(page.locator('#startBtn')).to_be_enabled(timeout=180000);assert not page.locator('#resultBody').is_visible();page.unroute('**/NotoSans-Regular.ttf');process()
  assert not errors,errors;assert not external,external
  report={'browser':channel,'version':browser.version,'text':text,'visual_mean_absolute_difference':difference,'glyph_matrices':len(positions),'embedded_unicode_font':True,'rotated_two_page_search':True,'page_errors':errors,'off_origin_requests':external};Path('.playwright-mcp/searchable-'+channel+'.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(report,ensure_ascii=False,indent=2));browser.close()
if __name__=='__main__':run()

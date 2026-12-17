"""Real pinned WASM and HEIF tests. Native ffprobe validates downloaded bytes."""
from contextlib import ExitStack
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import perf_counter
import json
import os
import subprocess
import tempfile
import threading
from PIL import Image
from playwright.sync_api import sync_playwright, expect

FIXTURES=Path(__file__).parent/'fixtures'/'media'
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
    def copyfile(self, source, outputfile):
        try: super().copyfile(source,outputfile)
        except (ConnectionAbortedError,ConnectionResetError,BrokenPipeError): pass
def probe(path):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-show_format','-show_streams','-of','json',str(path)],text=True))

def run():
    Path('.playwright-mcp').mkdir(exist_ok=True)
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory='dist')) as server, ExitStack() as cleanup, tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start();cleanup.callback(server.shutdown)
        origin=f'http://127.0.0.1:{server.server_port}'
        channel=os.environ.get('MINISERVICES_BROWSER','chrome')
        browser=pw.firefox.launch() if channel=='firefox' else pw.webkit.launch() if channel=='webkit' else pw.chromium.launch(channel=channel)
        context=browser.new_context(locale='ru-RU', viewport={'width':1280,'height':900},accept_downloads=True)
        page=context.new_page(); errors=[];external=[];requests=[];timings=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.on('request',lambda request: requests.append(request.url))
        page.on('request',lambda request: external.append(request.url) if not request.url.startswith((origin,'blob:','data:')) else None)
        def open_tool(route,file):
            page.goto(origin+route)
            page.locator('#fileInput').set_input_files(FIXTURES/file)
            expect(page.locator('#startBtn')).to_be_enabled()
        def process(label):
            before=perf_counter();page.locator('#startBtn').click()
            expect(page.locator('#resultBody')).to_be_visible(timeout=120000)
            expect(page.locator('#startBtn')).to_be_visible(timeout=10000)
            timings.append({'task':label,'seconds':round(perf_counter()-before,3)})
        def download(name):
            with page.expect_download() as downloaded:page.locator('#downloadBtn').click()
            out=Path(tmp)/name;downloaded.value.save_as(out);return out

        # Compare with the pre-existing converter, using the same tiny clip.
        page.goto(origin+'/en/video-converter/')
        page.locator('#fileInput').set_input_files(FIXTURES/'with-audio.mp4')
        before=perf_counter();page.locator('#convertBtn').click();expect(page.locator('#resultCard')).to_be_visible(timeout=120000)
        timings.append({'task':'existing-converter-cold','seconds':round(perf_counter()-before,3)})
        assert probe(download('baseline.mp4'))['streams'][0]['codec_name']=='h264'
        before=perf_counter();page.locator('#convertBtn').click();expect(page.locator('#resultCard')).to_be_visible(timeout=120000)
        timings.append({'task':'existing-converter-warm','seconds':round(perf_counter()-before,3)})
        requests.clear()

        open_tool('/en/video-to-mp3/','with-audio.mp4')
        assert not any('/vendor/' in url for url in requests),'engine loaded before explicit start'
        process('mp3-new-worker-cached-assets')
        expect(page.locator('#resultName')).to_have_value('with-audio-audio')
        assert page.locator('#resultExt').inner_text()=='.mp3'
        # The output name is editable; the extension stays tied to the bytes.
        page.locator('#resultName').fill('My recording')
        with page.expect_download() as downloaded:page.locator('#downloadBtn').click()
        assert downloaded.value.suggested_filename=='My recording.mp3',downloaded.value.suggested_filename
        audio=Path(tmp)/'audio.mp3';downloaded.value.save_as(audio); info=probe(audio)
        assert [stream['codec_type'] for stream in info['streams']]==['audio']
        assert info['streams'][0]['codec_name']=='mp3';assert abs(float(info['format']['duration'])-3)<.15
        page.locator('[data-setting="audioFormat"] button[value="wav"]').click()
        expect(page.locator('#mp3Settings')).to_be_hidden()
        process('wav-warm')
        expect(page.locator('#resultName')).to_have_value('with-audio-audio')
        assert page.locator('#resultExt').inner_text()=='.wav'
        wav=download('audio.wav')
        assert wav.read_bytes()[:4]==b'RIFF' and wav.read_bytes()[8:12]==b'WAVE'
        assert probe(wav)['streams'][0]['codec_name']=='pcm_s16le'
        page.locator('#resultName').fill('Edited audio')
        page.locator('#continueSpeech').click();expect(page).to_have_url(origin+'/en/video-to-srt/')
        expect(page.locator('#selectedName')).to_contain_text('Edited audio.wav')
        print('PASS: real MP3/WAV, duration, audio-only streams, renamed download and speech handoff')

        for file in ['with-audio.mov','with-audio.webm']:
            open_tool('/en/video-to-mp3/',file);process('mp3-'+file);assert probe(download('result.mp3'))['streams'][0]['codec_name']=='mp3'
        open_tool('/en/video-to-mp3/','silent-portrait.mp4');page.locator('#startBtn').click()
        expect(page.locator('#processStatus')).to_contain_text('no audio stream',timeout=120000)
        expect(page.locator('#resultBody')).to_be_hidden()
        open_tool('/en/video-to-mp3/','corrupt.mp4');page.locator('#startBtn').click()
        expect(page.locator('#processStatus')).to_contain_text('duration',timeout=120000)
        print('PASS: MOV/WebM input, no-audio and damaged-container recovery')

        open_tool('/en/compress-video/','with-audio.mp4');process('compress-unchanged')
        assert download('original.mp4').read_bytes()==(FIXTURES/'with-audio.mp4').read_bytes()
        page.locator('[data-setting="compressionMethod"] button[value="quality"]').click()
        expect(page.locator('#targetMB')).to_be_hidden()
        page.locator('[data-setting="crf"] button[value="18"]').click()
        expect(page.locator('#crf')).to_have_value('18')
        process('compress-quality')
        assert probe(download('quality.mp4'))['streams'][0]['codec_name']=='h264'
        page.locator('[data-setting="compressionMethod"] button[value="limit"]').click()
        page.locator('#customTarget').click()
        page.locator('#targetMB').fill('0.05');process('compress-size')
        compressed=download('compressed.mp4');assert compressed.stat().st_size<=50000
        info=probe(compressed);video=next(stream for stream in info['streams'] if stream['codec_type']=='video')
        assert video['codec_name']=='h264' and video['pix_fmt']=='yuv420p'
        assert video['width']==256 and video['height']==144
        assert compressed.read_bytes().index(b'moov') < compressed.read_bytes().index(b'mdat')
        page.locator('#targetMB').fill('0.01');page.locator('#startBtn').click()
        expect(page.locator('#processStatus')).to_contain_text('could not fit',timeout=120000)
        expect(page.locator('#resultBody')).to_be_hidden()
        for file in ['silent-portrait.mp4','vfr.mp4']:
            open_tool('/en/compress-video/',file);page.locator('#customTarget').click();page.locator('#targetMB').fill('0.04');process('compress-'+file)
            out=download('portrait.mp4');assert out.stat().st_size<=40000
            data=probe(out);assert all(stream['codec_type']!='audio' for stream in data['streams'])
        print('PASS: real target bytes, faststart/H.264/yuv420p, unchanged original, VFR and silent portrait')

        open_tool('/en/video-to-gif/','with-audio.mp4')
        page.locator('#gifStart').fill('1');page.locator('#gifEnd').fill('2.5');page.locator('[data-setting="gifSide"] button[value="320"]').click()
        expect(page.locator('#gifFps')).to_have_value('8')
        process('gif');out=download('clip.gif');data=out.read_bytes();assert data[:6] in [b'GIF87a',b'GIF89a']
        with Image.open(out) as im:
            assert im.size==(256,144);assert im.n_frames>1;assert im.info.get('loop')==0
            duration=0
            for index in range(im.n_frames):im.seek(index);duration+=im.info.get('duration',0)
        assert abs(duration-1500)<160
        page.locator('#gifEnd').fill('4');page.locator('#startBtn').click()
        expect(page.locator('#processStatus')).to_contain_text('Choose a range')
        print('PASS: real palette GIF, dimensions, loop, clip duration and range validation')

        # Cancel while WASM is loading, retry, and edit during the run.
        open_tool('/en/video-to-gif/','with-audio.mp4');page.locator('#startBtn').click();page.locator('#cancelBtn').click()
        expect(page.locator('#resultBody')).to_be_hidden();expect(page.locator('#startBtn')).to_be_enabled(timeout=15000)
        process('gif-retry')
        print('PASS: worker cancellation, stale result protection and retry')

        reference=json.loads((FIXTURES/'heic-reference.json').read_text())
        assert b'irot' in (FIXTURES/'rotated.heic').read_bytes() and reference['rotated.heic']['size']==[144,256]
        def force_heif_fallback(route):
            response=route.fetch()
            delay='const handler=self.onmessage;self.onmessage=event=>setTimeout(()=>handler(event),1000);' if slow_heif[0] else ''
            code=response.text().replace("bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });", 'throw new Error("native decoder unavailable in test");')
            route.fulfill(response=response,body=code+'\n'+delay)
        slow_heif=[False]
        page.route('**/shared/heif-worker.js',force_heif_fallback)
        can_render_heif=page.evaluate("typeof OffscreenCanvas === 'function'")
        if can_render_heif:
            for source in ['landscape.heic','portrait.heic','rotated.heic']:
                page.goto(origin+'/en/heic-to-jpg/');requests.clear()
                page.locator('#fileInput').set_input_files(FIXTURES/source)
                expect(page.locator('.queue-item')).to_have_count(1)
                assert not any('/vendor/heif/' in url for url in requests),'HEIF decoder loaded before convert'
                before=perf_counter();page.locator('#convertBtn').click();expect(page.locator('#resultBody')).to_be_visible(timeout=120000)
                page.wait_for_function("!document.getElementById('downloadBtn').hidden || document.querySelector('#resultList .is-error')",timeout=120000)
                assert page.locator('#resultList .is-error').count()==0,page.locator('#resultList').inner_text()
                expect(page.locator('#downloadBtn')).to_be_visible(timeout=120000)
                timings.append({'task':source,'seconds':round(perf_counter()-before,3)})
                out=download('converted.jpg');assert out.read_bytes().startswith(b'\xff\xd8\xff')
                assert any('/vendor/heif/libheif-bundle.mjs' in url for url in requests),'WASM fallback was not loaded'
                im=Image.open(out).convert('RGB');assert list(im.size)==reference[source]['size'],(source,im.size,reference[source])
                color=im.getpixel((im.width//4,im.height//4));assert max(abs(a-b) for a,b in zip(color,reference[source]['top_left']))<30,(source,color,reference[source])
            page.evaluate("scrollTo({top:0,behavior:'instant'})")
            page.screenshot(path='.playwright-mcp/media-heic-result.png',full_page=True,animations='disabled')
            page.locator('input[name="format"][value="png"]').check();page.locator('#convertBtn').click();expect(page.locator('#resultBody')).to_be_visible(timeout=120000)
            assert download('converted.png').read_bytes().startswith(b'\x89PNG')
            print('PASS: real HEIF WASM, primary image orientation, JPEG/PNG signatures and colors')

            page.goto(origin+'/en/heic-to-jpg/');slow_heif[0]=True
            page.locator('#fileInput').set_input_files(FIXTURES/'landscape.heic')
            page.locator('#convertBtn').click();page.get_by_role('button',name='Cancel',exact=True).click()
            page.wait_for_timeout(1100)
            expect(page.locator('#downloadBtn')).to_be_hidden()
            expect(page.locator('#processStatus')).to_contain_text('cancelled')
            slow_heif[0]=False
            print('PASS: HEIF worker cancellation and absence of late output')

            page.goto(origin+'/en/heic-to-jpg/')
            many=[{'name':str(i)+'.heic','mimeType':'image/heic','buffer':(FIXTURES/'landscape.heic').read_bytes()} for i in range(21)]
            page.locator('#fileInput').set_input_files(many)
            expect(page.locator('.queue-item')).to_have_count(20)
            expect(page.locator('#fileErrors')).to_contain_text('20')
            print('PASS: HEIC batch limit rejects excess inputs with the correct limit')

            # Multiple identical names must remain distinct in ZIP.
            import zipfile
            page.goto(origin+'/en/heic-to-jpg/')
            page.locator('#fileInput').set_input_files([{'name':'same.heic','mimeType':'image/heic','buffer':(FIXTURES/'landscape.heic').read_bytes()},{'name':'same.heic','mimeType':'image/heic','buffer':(FIXTURES/'portrait.heic').read_bytes()}])
            page.locator('#convertBtn').click();expect(page.locator('#zipBtn')).to_be_visible(timeout=120000)
            with page.expect_download() as downloaded:page.locator('#zipBtn').click()
            with zipfile.ZipFile(downloaded.value.path()) as archive:assert len(set(archive.namelist()))==2
            page.locator('#continuePdf').click();expect(page).to_have_url(origin+'/en/photos-to-pdf/');expect(page.locator('.queue-item')).to_have_count(2)
            print('PASS: duplicate HEIC names in ZIP and local photo-to-PDF handoff')

        else:
            page.goto(origin+'/en/heic-to-jpg/')
            page.locator('#fileInput').set_input_files(FIXTURES/'landscape.heic')
            page.locator('#convertBtn').click()
            expect(page.locator('#resultList .is-error')).to_contain_text('OffscreenCanvas',timeout=15000)
            expect(page.locator('#downloadBtn')).to_be_hidden()
            expect(page.locator('#convertBtn')).to_be_enabled()
            print('PASS: HEIF capability unavailable; clear error, no download and retry available')

        page.set_viewport_size({'width':320,'height':760})
        for route in ['video-v-mp3','en/video-to-mp3','szhat-video','en/compress-video','video-v-gif','en/video-to-gif','heic-v-jpg','en/heic-to-jpg']:
            page.goto(origin+'/'+route+'/');assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),route
            page.keyboard.press('Tab')
            if channel=='webkit':
                # WebKit's default Tab policy skips links. Verify a visible
                # keyboard target and the skip link's Enter action separately.
                assert page.evaluate("document.activeElement.matches(':focus-visible')")
                page.locator('.skip-link').focus();page.keyboard.press('Enter')
                assert page.evaluate("document.activeElement.id === 'main'")
            else:
                assert page.locator('.skip-link').evaluate("link=>link.matches(':focus-visible')")
        page.screenshot(path='.playwright-mcp/media-heic-mobile.png',full_page=True,animations='disabled')
        page.goto(origin+'/en/compress-video/');page.locator('#fileInput').set_input_files(FIXTURES/'with-audio.mp4')
        page.emulate_media(color_scheme='dark');page.screenshot(path='.playwright-mcp/media-compress-dark.png',full_page=True,animations='disabled')
        print('PASS: all eight RU/EN pages, keyboard entry and 320px layout')
        environment=page.evaluate('({browser:navigator.userAgent,deviceMemory:navigator.deviceMemory,cores:navigator.hardwareConcurrency})')
        environment['heifWorkerCanvas']=can_render_heif
        report='expansion-benchmark.json' if channel=='chrome' else f'expansion-benchmark-{channel}.json'
        Path('.playwright-mcp',report).write_text(json.dumps({'environment':environment,'timings':timings},indent=2))
        assert not errors,errors;assert not external,external
        context.close();browser.close();print('PASS: no uncaught errors or off-origin application requests')

if __name__=='__main__':run()

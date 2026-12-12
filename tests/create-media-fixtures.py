"""Reproducible, synthetic fixtures only. Requires native FFmpeg and Pillow-HEIF."""
from pathlib import Path
import subprocess
import json
from PIL import Image, ImageDraw
import pillow_heif

root = Path(__file__).parent / 'fixtures' / 'media'
root.mkdir(exist_ok=True)
def ffmpeg(*args):
    subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y',*map(str,args)], check=True)

for ext, codecs in [('mp4',['-c:v','libx264','-c:a','aac']), ('mov',['-c:v','libx264','-c:a','aac']), ('webm',['-c:v','libvpx-vp9','-c:a','libopus'])]:
    ffmpeg('-f','lavfi','-i','testsrc2=size=256x144:rate=12:duration=3','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=3',*codecs,'-pix_fmt','yuv420p','-shortest',root/f'with-audio.{ext}')
ffmpeg('-f','lavfi','-i','testsrc2=size=144x256:rate=12:duration=3','-an','-c:v','libx264','-pix_fmt','yuv420p',root/'silent-portrait.mp4')
ffmpeg('-f','lavfi','-i','testsrc2=size=320x180:rate=20:duration=4','-vf',"select='not(mod(n,3))'",'-fps_mode','vfr','-an','-c:v','libx264','-pix_fmt','yuv420p',root/'vfr.mp4')
(root/'corrupt.mp4').write_bytes(b'This is not a video container.')
pillow_heif.register_heif_opener()
for name,size,orientation in [('landscape',(256,144),1),('portrait',(144,256),1),('rotated',(256,144),6)]:
    im=Image.new('RGB',size,'white'); draw=ImageDraw.Draw(im)
    draw.rectangle((0,0,size[0]//2,size[1]//2),fill='red')
    draw.rectangle((size[0]//2,0,size[0],size[1]//2),fill='green')
    draw.rectangle((0,size[1]//2,size[0]//2,size[1]),fill='blue')
    draw.rectangle((size[0]//2,size[1]//2,size[0],size[1]),fill='yellow')
    exif=Image.Exif();exif[274]=orientation
    im.save(root/f'{name}.heic',quality=90,exif=exif.tobytes())
print('Created synthetic media fixtures in',root)
references={}
for path in root.glob('*.heic'):
    image=Image.open(path).convert('RGB')
    references[path.name]={'size':list(image.size),'top_left':list(image.getpixel((image.width//4,image.height//4)))}
(root/'heic-reference.json').write_text(json.dumps(references,indent=2)+'\n')
assert b'irot' in (root/'rotated.heic').read_bytes(), 'rotation fixture must contain a container transform'
assert references['rotated.heic']['size']==[144,256]

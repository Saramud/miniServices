"""Deterministic synthetic test assets (CC0), apart from credited Navy portrait."""
from pathlib import Path
import json
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from pypdf import PdfReader, PdfWriter
from pypdf.constants import UserAccessPermissions

out=Path(__file__).parent/'fixtures'/'vision';out.mkdir(exist_ok=True)
font_path=next(p for p in [Path('C:/Windows/Fonts/arial.ttf'),Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')] if p.exists())
font=ImageFont.truetype(str(font_path),44)
samples={
 'english':'Local files stay on your device.\nHello world 12345\nDocuments ready for printing.',
 'russian':'Файлы остаются на устройстве.\nРусский текст на фотографии\nДокументы готовы к печати.',
 'mixed':'MiniServices local OCR\nHello world 12345\nРусский текст на фотографии\nДокументы готовы к печати.',
 'long-word':'electroencephalographically\n1234567890 ABCDEFGHIJKLMNOP',
 'low-contrast':'Слабый контраст фотографии\nHello world 12345',
 'blank':'',
}
for name,text in samples.items():
 im=Image.new('RGB',(1400,600),(65,65,65) if name=='low-contrast' else 'white');d=ImageDraw.Draw(im)
 d.multiline_text((60,60),text,font=font,fill=(130,130,130) if name=='low-contrast' else 'black',spacing=25);im.save(out/f'{name}.png')
Image.open(out/'russian.png').transpose(Image.Transpose.ROTATE_90).save(out/'rotated.png')
samples['rotated']=samples['russian'];(out/'expected.json').write_text(json.dumps(samples,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
# A product silhouette with exact known mask, deliberately synthetic.
im=Image.new('RGB',(800,800),'#edf3fc');mask=Image.new('L',im.size);d=ImageDraw.Draw(im);m=ImageDraw.Draw(mask)
for painter,color in [(d,'#3465ba'),(m,255)]:
 painter.rounded_rectangle((280,240,520,720),radius=55,fill=color);painter.rectangle((340,130,460,270),fill=color);painter.rounded_rectangle((330,90,470,160),radius=10,fill=color)
d.rounded_rectangle((310,350,490,560),radius=10,fill='#faf0c7');d.text((335,400),'SOAP',fill='#243c64',font=font)
im.save(out/'product.png');mask.save(out/'product-mask.png')
# Coarse manual portrait silhouette: metric tests body retention, not hair quality.
im=Image.open(out/'grace-hopper.jpg');mask=Image.new('L',im.size);d=ImageDraw.Draw(mask)
points=[(8,600),(28,413),(42,387),(78,367),(163,341),(177,306),(160,277),(149,214),(142,151),(155,91),(196,47),(223,22),(287,22),(333,47),(359,90),(373,124),(370,177),(379,211),(365,284),(350,317),(364,337),(418,356),(483,383),(505,436),(511,600)]
d.polygon(points,fill=255);mask.save(out/'portrait-mask.png')
pdfmetrics.registerFont(TTFont('FixtureSans',str(font_path)))
c=canvas.Canvas(str(out/'mixed.pdf'),pagesize=(700,400));c.setFont('FixtureSans',24);c.drawString(40,340,'Text layer first 12345');c.showPage();c.drawImage(str(out/'russian.png'),0,100,width=700,height=300);c.showPage();c.showPage();c.save()
reader=PdfReader(out/'mixed.pdf')
for name,password,permissions in [('password.pdf','localpass',UserAccessPermissions.all()),('restricted.pdf','',UserAccessPermissions.PRINT)]:
 writer=PdfWriter();writer.append(reader);writer.encrypt(password,owner_password='owner-fixture',permissions_flag=permissions);writer.write(out/name)
writer=PdfWriter()
for _ in range(21):writer.add_page(reader.pages[1])
writer.write(out/'21-scans.pdf')

Scanner images, corner annotations, subtitle files and text are synthetic
fixtures created by `tests/create-stage3-fixtures.py`; dedicated to CC0.
The VTT intentionally contains inert HTML-like text to verify safe rendering.

english.wav and russian.wav contain synthetic speech of these original texts:

- English: Hello. The meeting starts at ten. We will review the document tomorrow.
- Russian: Здравствуйте. Встреча начнётся в десять. Завтра мы проверим документы.

Generated locally with installed Windows System.Speech voices Microsoft Zira
Desktop and Microsoft Irina Desktop, respectively. No speech engine or voice
model is distributed. These short clips test the actual pinned Whisper model;
they do not represent real recordings or a speech quality benchmark.

# Recorded speech fixtures

`russian-word-derivation.wav` is real recorded Russian speech, not TTS.

- Speaker: **Sergey Podkopaev**; original recording 24 January 2017.
- Source: [Ru-Russian language part 5 3 word derivation.ogg](https://commons.wikimedia.org/wiki/File:Ru-Russian_language_part_5_3_word_derivation.ogg),
  a spoken version of the Russian Wikipedia article «Русский язык».
- Recording/text license: **CC BY-SA 3.0 Unported**,
  https://creativecommons.org/licenses/by-sa/3.0/ . The original article's
  contributors are credited through the source file page and linked history.
- Source revision: Commons file revision **28 September 2018 21:48 UTC**,
  noise reduction/time stretching credited to **Andrybak** on the source page.
- Original file: 400,518 bytes, SHA-1
  `122c8b736f09d40d226db9440934b61de2accefc`.
- Our change: converted the complete 23.253-second Ogg recording to mono
  16 kHz PCM16 WAV using FFmpeg; no passage removed or words edited.
- Derived WAV remains **CC BY-SA 3.0**, not the project's code license.
  SHA-256: `23413b9c6f28daa10460ece8274d606ceb2d10e866ae8d4f41fbaa55862983e4`.

The fixture tests the actual browser speech pipeline on recorded human speech.
No human-verified verbatim reference transcript is supplied, so its output
must not be treated as a WER/CER accuracy benchmark or a verified transcript.

`english-jfk.wav` is the complete 11-second `tests/jfk.flac` test clip from
[OpenAI Whisper](https://github.com/openai/whisper), pinned to revision
`86098128c0b4f24f0e2aa2994de830614b474227`. It contains recorded English speech,
not TTS. The upstream repository distributes the fixture under its MIT license;
the full notice is in `LICENSE-whisper-MIT.txt`.

- Source FLAC SHA-256:
  `63a4b1e4c1dc655ac70961ffbf518acd249df237e5a0152faae9a4a836949715`.
- Our change: converted the complete clip to mono 16 kHz PCM16 WAV with FFmpeg.
- WAV SHA-256:
  `98b789a511428a0782d07db8fa4aa559f3091a2284408b910581fb467ffa9677`.
- Upstream `tests/test_transcribe.py` checks the phrases “my fellow americans”,
  “your country” and “do for you”. Our pipeline evaluation uses those checks,
  not a fabricated complete gold transcript or an overall accuracy percentage.

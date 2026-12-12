import { serializeSubtitles } from './subtitles.js';
export const MAX_TRANSLATION_CUES = 1000;
export const MAX_TRANSLATION_BYTES = 2 * 1024 * 1024;
export function subtitleEditorExport(parsed, edits, format, { untranslated = '[NOT TRANSLATED]' } = {}) {
  const completed = parsed.cues.filter((cue, index) => cue.text.trim() && edits.has(index)).length;
  const partial = completed > 0 && completed < parsed.cues.filter((cue) => cue.text.trim()).length;
  const cues = parsed.cues.map((cue, index) => {
    let text = edits.has(index) ? edits.get(index) : partial && cue.text.trim() ? `${untranslated}\n${cue.text}` : cue.text;
    text = String(text).replace(/\r\n?/g, '\n');
    return { ...cue, text, textLines: text.split('\n') };
  });
  return { text: serializeSubtitles({ ...parsed, cues }, format), partial };
}
export function cueReadingWarning(cue, text) {
  const visible = String(text).replace(/<[^>]*>/g, '').replace(/&[^;]+;/g, 'X');
  const cps = [...visible.replace(/\s/g, '')].length / Math.max(.001, (cue.endMs - cue.startMs) / 1000);
  return cps > 20 || visible.length > cue.text.length * 1.5 + 15;
}

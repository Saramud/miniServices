import { serializeSubtitles } from './subtitles.js';
import { wrapCueLines } from './subtitle-translation.js';
export const MAX_TRANSLATION_CUES = 1000;
export const MAX_TRANSLATION_BYTES = 2 * 1024 * 1024;
export const MAX_READING_CPS = 20;
export const MAX_SUBTITLE_LINE = 42;
export const MAX_SUBTITLE_LINES = 2;
export function validCueText(text) {
  const value = String(text).replace(/\r\n?/g, '\n');
  // Blank lines are cue separators in both formats. Keep an entirely empty
  // cue valid, but never silently remove the user's interior line breaks.
  return !value.trim() || value.split('\n').every((line) => line.trim().length > 0);
}
export function subtitleEditorExport(parsed, edits, format, { untranslated = '[NOT TRANSLATED]' } = {}) {
  const completed = parsed.cues.filter((cue, index) => cue.text.trim() && edits.has(index)).length;
  const partial = completed > 0 && completed < parsed.cues.filter((cue) => cue.text.trim()).length;
  const cues = parsed.cues.map((cue, index) => {
    let text = edits.has(index) ? edits.get(index) : partial && cue.text.trim() ? `${untranslated}\n${cue.text}` : cue.text;
    text = String(text).replace(/\r\n?/g, '\n');
    if (!validCueText(text)) throw new Error('cue-breaks');
    return { ...cue, text, textLines: text.split('\n') };
  });
  return { text: serializeSubtitles({ ...parsed, cues }, format, { preserveIds: true }), partial };
}
const visibleReadingText = (text) => String(text ?? '').replace(/<[^>]*>/g, '').replace(/&[^;]+;/g, 'X');
/**
 * Concrete readability checks for one cue. Timing is never changed
 * automatically: the editor reports the problem and leaves the fix to the user.
 */
export function cueReadingIssues(cue, text) {
  const value = String(text ?? '');
  const visible = visibleReadingText(value);
  const lines = value.split('\n');
  const cps = [...visible.replace(/\s/g, '')].length / Math.max(.001, (cue.endMs - cue.startMs) / 1000);
  const issues = [];
  if (cps > MAX_READING_CPS) issues.push({ code: 'cps', cps: Math.round(cps) });
  if (lines.length > MAX_SUBTITLE_LINES) issues.push({ code: 'lines', count: lines.length });
  if (lines.some((line) => [...visibleReadingText(line)].length > MAX_SUBTITLE_LINE)) issues.push({ code: 'lineLength' });
  if (visible.length > cue.text.length * 1.5 + 15) issues.push({ code: 'length' });
  return issues;
}
export function cueReadingWarning(cue, text) {
  return cueReadingIssues(cue, text).length > 0;
}
/**
 * Deterministic translation checks that do not need an external model:
 * numbers, an unchanged text, and output that clearly stayed in the source script.
 */
export function cueTranslationIssues(cue, text, { sourceLanguage = '', targetLanguage = '' } = {}) {
  const issues = cueReadingIssues(cue, text);
  const sourceText = String(cue.text ?? '');
  const targetText = String(text ?? '');
  if (!sourceText.trim() || !targetText.trim() || sourceLanguage === targetLanguage) return issues;
  const sourceVisible = visibleReadingText(sourceText);
  const targetVisible = visibleReadingText(targetText);
  const numbers = (value) => value.match(/\d+(?:[.,:]\d+)*/g) || [];
  const sourceNumbers = numbers(sourceVisible);
  const targetNumbers = numbers(targetVisible);
  const missing = sourceNumbers.filter((number) => !targetNumbers.includes(number));
  if (missing.length) issues.push({ code: 'numbers', values: [...new Set(missing)].slice(0, 4) });
  const sourceWords = sourceVisible.replace(/\s+/g, ' ').trim();
  const targetWords = targetVisible.replace(/\s+/g, ' ').trim();
  if (sourceWords && sourceWords.toLocaleLowerCase() === targetWords.toLocaleLowerCase()) {
    issues.push({ code: 'untranslated' });
  } else if (targetLanguage === 'ru' && /\p{L}/u.test(targetVisible) && !/\p{Script=Cyrillic}/u.test(targetVisible)) {
    issues.push({ code: 'script' });
  } else if (targetLanguage === 'en' && /\p{L}/u.test(targetVisible) && !/[A-Za-z]/.test(targetVisible)) {
    issues.push({ code: 'script' });
  }
  return issues;
}
export function cueTranslationWarning(cue, text, languages) {
  return cueTranslationIssues(cue, text, languages).length > 0;
}
/** Split one cue at a word boundary near its middle for the manual split action. */
export function splitCueTextInHalf(text) {
  const words = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length < 2) return null;
  const lengths = words.map((word) => [...word].length);
  const total = lengths.reduce((sum, length) => sum + length, 0) + (words.length - 1);
  let best = 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  let consumed = 0;
  for (let cut = 1; cut < words.length; cut += 1) {
    consumed += lengths[cut - 1] + (cut > 1 ? 1 : 0);
    const distance = Math.abs(consumed - total / 2);
    if (distance < bestDistance) { bestDistance = distance; best = cut; }
  }
  const first = words.slice(0, best).join(' ');
  const second = words.slice(best).join(' ');
  return first && second ? [first, second] : null;
}
export function splitSubtitleCue(cue, text) {
  const parts = splitCueTextInHalf(text);
  if (!parts) return null;
  const duration = cue.endMs - cue.startMs;
  if (duration < 400) return null;
  const firstSize = [...visibleReadingText(parts[0]).replace(/\s/g, '')].length;
  const secondSize = [...visibleReadingText(parts[1]).replace(/\s/g, '')].length;
  const splitMs = Math.max(200, Math.min(duration - 200, Math.round(duration * (firstSize / Math.max(1, firstSize + secondSize)))));
  const firstText = wrapCueLines(parts[0]);
  const secondText = wrapCueLines(parts[1]);
  return {
    first: { ...cue, endMs: cue.startMs + splitMs, text: firstText, textLines: firstText.split('\n') },
    second: { ...cue, id: '', startMs: cue.startMs + splitMs, endMs: cue.endMs, text: secondText, textLines: secondText.split('\n') },
  };
}

/**
 * The tools that actually have a page, their language routes and the file
 * kinds they accept. Handoff UI reads this table instead of hard-coding
 * per-page links, so a target is never offered unless the page exists.
 */

export const TOOL_REGISTRY = Object.freeze([
  Object.freeze({ id: 'audio-to-text', ru: '/audio-v-tekst/', en: '/en/audio-to-text/', accepts: Object.freeze(['video', 'audio']), produces: Object.freeze(['text', 'plain-text']), icon: 'catalog-icon-subtitles' }),
  Object.freeze({ id: 'translate-subtitles', ru: '/perevesti-subtitry/', en: '/en/translate-subtitles/', accepts: Object.freeze(['text']), produces: Object.freeze(['text']), icon: 'catalog-icon-subtitles' }),
  Object.freeze({ id: 'document-scanner', ru: '/skaner-dokumentov/', en: '/en/document-scanner/', accepts: Object.freeze(['image']), produces: Object.freeze(['pdf']), icon: 'catalog-icon-photo-pdf' }),
  Object.freeze({ id: 'id-photo', ru: '/foto-na-dokumenty/', en: '/en/id-photo-maker/', accepts: Object.freeze(['image']), produces: Object.freeze(['image', 'pdf']), icon: 'catalog-icon-crop' }),
  Object.freeze({ id: 'remove-background', ru: '/udalit-fon/', en: '/en/remove-background/', accepts: Object.freeze(['image']), produces: Object.freeze(['image']), icon: 'catalog-icon-clean-metadata' }),
  Object.freeze({ id: 'pdf-to-text', ru: '/pdf-v-tekst/', en: '/en/pdf-to-text/', accepts: Object.freeze(['pdf']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-pdf-jpg' }),
  Object.freeze({ id: 'image-to-text', ru: '/raspoznat-tekst-s-foto/', en: '/en/image-to-text/', accepts: Object.freeze(['image']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-subtitles' }),
  Object.freeze({ id: 'heic-to-jpg', ru: '/heic-v-jpg/', en: '/en/heic-to-jpg/', accepts: Object.freeze(['heif']), produces: Object.freeze(['image']), icon: 'catalog-icon-convert-image' }),
  Object.freeze({ id: 'gifEnd', ru: '/video-v-gif/', en: '/en/video-to-gif/', accepts: Object.freeze(['video']), produces: Object.freeze(['gif']), icon: 'catalog-icon-video-convert' }),
  Object.freeze({ id: 'compress-video', ru: '/szhat-video/', en: '/en/compress-video/', accepts: Object.freeze(['video']), produces: Object.freeze(['video']), icon: 'catalog-icon-video-convert' }),
  Object.freeze({ id: 'video-to-mp3', ru: '/video-v-mp3/', en: '/en/video-to-mp3/', accepts: Object.freeze(['video']), produces: Object.freeze(['audio']), icon: 'catalog-icon-video-convert' }),
  Object.freeze({ id: 'summarize-pdf', ru: '/konspekt-pdf/', en: '/en/summarize-pdf/', accepts: Object.freeze(['pdf', 'plain-text']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-pdf-jpg' }),
  Object.freeze({ id: 'translate-pdf', ru: '/perevesti-pdf/', en: '/en/translate-pdf/', accepts: Object.freeze(['pdf', 'plain-text']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-pdf-jpg' }),
  Object.freeze({
    id: 'print',
    ru: '/pechat-na-a4/',
    en: '/en/print-image-on-multiple-pages/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-poster',
  }),
  Object.freeze({
    id: 'photos-to-pdf',
    ru: '/foto-v-pdf/',
    en: '/en/photos-to-pdf/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-photo-pdf',
  }),
  Object.freeze({
    id: 'compress',
    ru: '/szhat-foto/',
    en: '/en/batch-image-compressor/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-compress',
  }),
  Object.freeze({
    id: 'image-converter',
    ru: '/konverter-izobrazheniy/',
    en: '/en/image-converter/',
    accepts: Object.freeze(['image', 'heif']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-convert-image',
  }),
  Object.freeze({
    id: 'crop-image',
    ru: '/obrezat-foto/',
    en: '/en/crop-image/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-crop',
  }),
  Object.freeze({
    id: 'resize-image',
    ru: '/izmenit-razmer-foto/',
    en: '/en/resize-image/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-resize',
  }),
  Object.freeze({
    id: 'sign-pdf',
    ru: '/podpisat-pdf/',
    en: '/en/sign-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-sign-pdf',
  }),
  Object.freeze({
    id: 'compress-pdf',
    ru: '/szhat-pdf/',
    en: '/en/compress-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-compress-pdf',
  }),
  Object.freeze({
    id: 'remove-exif',
    ru: '/udalit-exif/',
    en: '/en/remove-exif/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-clean-metadata',
  }),
  Object.freeze({
    id: 'pdf-to-image',
    ru: '/pdf-v-jpg/',
    en: '/en/pdf-to-jpg/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-pdf-jpg',
  }),
  Object.freeze({
    id: 'merge-pdf',
    ru: '/obedinit-pdf/',
    en: '/en/merge-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-merge-pdf',
  }),
  Object.freeze({
    id: 'split-pdf',
    ru: '/razdelit-pdf/',
    en: '/en/split-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-split-pdf',
  }),
  Object.freeze({
    id: 'organize-pdf',
    ru: '/stranicy-pdf/',
    en: '/en/organize-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-organize-pdf',
  }),
  Object.freeze({
    id: 'video-convert',
    ru: '/konvertirovat-video/',
    en: '/en/video-converter/',
    accepts: Object.freeze(['video']),
    produces: Object.freeze(['video', 'audio']),
    icon: 'catalog-icon-video-convert',
  }),
  Object.freeze({
    id: 'video-to-srt',
    ru: '/video-v-srt/',
    en: '/en/video-to-srt/',
    accepts: Object.freeze(['video', 'audio']),
    produces: Object.freeze(['text']),
    icon: 'catalog-icon-subtitles',
  }),
  Object.freeze({
    id: 'subtitles',
    ru: '/sinhronizaciya-subtitrov/',
    en: '/en/subtitle-sync/',
    accepts: Object.freeze(['text']),
    produces: Object.freeze(['text']),
    icon: 'catalog-icon-sync',
  }),
]);

export function normalizePath(pathname) {
  let path = String(pathname || '/');
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1) path = path.replace(/\/+$/, '');
  return `${path}/`;
}

export function toolById(id) {
  return TOOL_REGISTRY.find((tool) => tool.id === id) || null;
}

export function toolByPath(pathname) {
  const path = normalizePath(pathname);
  return TOOL_REGISTRY.find((tool) => tool.ru === path || tool.en === path) || null;
}

export function routeFor(tool, lang) {
  if (!tool) return null;
  return String(lang || 'ru').toLowerCase().startsWith('en') ? tool.en : tool.ru;
}

/**
 * A target is offered only when it accepts every produced kind and is not the
 * tool that produced the files.
 */
export function handoffTargets(sourceToolId, kinds) {
  const unique = [...new Set(kinds || [])];
  if (!unique.length) return [];
  return TOOL_REGISTRY.filter((tool) =>
    tool.id !== sourceToolId && unique.every((kind) => tool.accepts.includes(kind)));
}

export function artifactKindForMime(mime, fallback = 'file') {
  const type = String(mime || '').toLowerCase();
  if (type === 'image/heic' || type === 'image/heif') return 'heif';
  if (type === 'image/gif') return 'gif';
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('text/') || type === 'application/x-subrip' || type.endsWith('vtt')) return 'text';
  return fallback;
}

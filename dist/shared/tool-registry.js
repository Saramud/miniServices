/**
 * The tools that actually have a page, their language routes and the file
 * kinds they accept. Handoff UI reads this table instead of hard-coding
 * per-page links, so a target is never offered unless the page exists.
 */

export const TOOL_REGISTRY = Object.freeze([
  Object.freeze({ id: 'audio-to-text', multiple: true, titleRu: 'Аудио в текст', titleEn: 'Audio to text', ru: '/audio-v-tekst/', en: '/en/audio-to-text/', accepts: Object.freeze(['video', 'audio']), produces: Object.freeze(['text', 'plain-text']), icon: 'catalog-icon-subtitles' }),
  Object.freeze({ id: 'translate-subtitles', titleRu: 'Перевести субтитры', titleEn: 'Translate subtitles', ru: '/perevesti-subtitry/', en: '/en/translate-subtitles/', accepts: Object.freeze(['text']), produces: Object.freeze(['text']), icon: 'catalog-icon-subtitles' }),
  Object.freeze({ id: 'document-scanner', multiple: true, titleRu: 'Сканер документов', titleEn: 'Document scanner', ru: '/skaner-dokumentov/', en: '/en/document-scanner/', accepts: Object.freeze(['image']), produces: Object.freeze(['pdf']), icon: 'catalog-icon-photo-pdf' }),
  Object.freeze({ id: 'id-photo', titleRu: 'Фото на документы', titleEn: 'ID photo', ru: '/foto-na-dokumenty/', en: '/en/id-photo-maker/', accepts: Object.freeze(['image']), produces: Object.freeze(['image', 'pdf']), icon: 'catalog-icon-crop' }),
  Object.freeze({ id: 'remove-background', titleRu: 'Удалить фон', titleEn: 'Remove background', ru: '/udalit-fon/', en: '/en/remove-background/', accepts: Object.freeze(['image']), produces: Object.freeze(['image']), icon: 'catalog-icon-clean-metadata' }),
  Object.freeze({ id: 'pdf-to-text', titleRu: 'PDF в текст', titleEn: 'PDF to text', ru: '/pdf-v-tekst/', en: '/en/pdf-to-text/', accepts: Object.freeze(['pdf']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-pdf-jpg' }),
  Object.freeze({ id: 'image-to-text', titleRu: 'Текст с фото', titleEn: 'Image to text', ru: '/raspoznat-tekst-s-foto/', en: '/en/image-to-text/', accepts: Object.freeze(['image']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-subtitles' }),
  Object.freeze({ id: 'heic-to-jpg', multiple: true, titleRu: 'HEIC в JPG', titleEn: 'HEIC to JPG', ru: '/heic-v-jpg/', en: '/en/heic-to-jpg/', accepts: Object.freeze(['heif']), produces: Object.freeze(['image']), icon: 'catalog-icon-convert-image' }),
  Object.freeze({ id: 'gifEnd', titleRu: 'Видео в GIF', titleEn: 'Video to GIF', ru: '/video-v-gif/', en: '/en/video-to-gif/', accepts: Object.freeze(['video']), produces: Object.freeze(['gif']), icon: 'catalog-icon-video-convert' }),
  Object.freeze({ id: 'compress-video', titleRu: 'Сжать видео', titleEn: 'Compress video', ru: '/szhat-video/', en: '/en/compress-video/', accepts: Object.freeze(['video']), produces: Object.freeze(['video']), icon: 'catalog-icon-video-convert' }),
  Object.freeze({ id: 'video-to-mp3', titleRu: 'Видео в MP3', titleEn: 'Video to MP3', ru: '/video-v-mp3/', en: '/en/video-to-mp3/', accepts: Object.freeze(['video']), produces: Object.freeze(['audio']), icon: 'catalog-icon-video-convert' }),
  Object.freeze({ id: 'summarize-pdf', titleRu: 'Конспект PDF', titleEn: 'Summarize PDF', ru: '/konspekt-pdf/', en: '/en/summarize-pdf/', accepts: Object.freeze(['pdf', 'plain-text']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-pdf-jpg' }),
  Object.freeze({ id: 'translate-pdf', titleRu: 'Перевести PDF', titleEn: 'Translate PDF', ru: '/perevesti-pdf/', en: '/en/translate-pdf/', accepts: Object.freeze(['pdf', 'plain-text']), produces: Object.freeze(['plain-text']), icon: 'catalog-icon-pdf-jpg' }),
  Object.freeze({
    id: 'print', titleRu: 'Печать постером', titleEn: 'Print poster',
    ru: '/pechat-na-a4/',
    en: '/en/print-image-on-multiple-pages/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-poster',
  }),
  Object.freeze({
    id: 'photos-to-pdf', multiple: true, titleRu: 'Фото в PDF', titleEn: 'Photos to PDF',
    ru: '/foto-v-pdf/',
    en: '/en/photos-to-pdf/',
    accepts: Object.freeze(['image', 'heif']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-photo-pdf',
  }),
  Object.freeze({
    id: 'compress', multiple: true, titleRu: 'Сжать фото', titleEn: 'Compress photos',
    ru: '/szhat-foto/',
    en: '/en/batch-image-compressor/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-compress',
  }),
  Object.freeze({
    id: 'image-converter', multiple: true, titleRu: 'Конвертировать фото', titleEn: 'Convert image',
    ru: '/konverter-izobrazheniy/',
    en: '/en/image-converter/',
    accepts: Object.freeze(['image', 'heif']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-convert-image',
  }),
  Object.freeze({
    id: 'crop-image', titleRu: 'Обрезать фото', titleEn: 'Crop image',
    ru: '/obrezat-foto/',
    en: '/en/crop-image/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-crop',
  }),
  Object.freeze({
    id: 'resize-image', multiple: true, titleRu: 'Изменить размер', titleEn: 'Resize image',
    ru: '/izmenit-razmer-foto/',
    en: '/en/resize-image/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-resize',
  }),
  Object.freeze({
    id: 'sign-pdf', titleRu: 'Подписать PDF', titleEn: 'Sign PDF',
    ru: '/podpisat-pdf/',
    en: '/en/sign-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-sign-pdf',
  }),
  Object.freeze({
    id: 'compress-pdf', titleRu: 'Сжать PDF', titleEn: 'Compress PDF',
    ru: '/szhat-pdf/',
    en: '/en/compress-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-compress-pdf',
  }),
  Object.freeze({
    id: 'remove-exif', multiple: true, titleRu: 'Удалить метаданные', titleEn: 'Remove metadata',
    ru: '/udalit-exif/',
    en: '/en/remove-exif/',
    accepts: Object.freeze(['image']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-clean-metadata',
  }),
  Object.freeze({
    id: 'pdf-to-image', titleRu: 'PDF в JPG', titleEn: 'PDF to JPG',
    ru: '/pdf-v-jpg/',
    en: '/en/pdf-to-jpg/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['image']),
    icon: 'catalog-icon-pdf-jpg',
  }),
  Object.freeze({
    id: 'merge-pdf', multiple: true, titleRu: 'Объединить PDF', titleEn: 'Merge PDF',
    ru: '/obedinit-pdf/',
    en: '/en/merge-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-merge-pdf',
  }),
  Object.freeze({
    id: 'split-pdf', titleRu: 'Разделить PDF', titleEn: 'Split PDF',
    ru: '/razdelit-pdf/',
    en: '/en/split-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-split-pdf',
  }),
  Object.freeze({
    id: 'organize-pdf', titleRu: 'Страницы PDF', titleEn: 'Organize PDF',
    ru: '/stranicy-pdf/',
    en: '/en/organize-pdf/',
    accepts: Object.freeze(['pdf']),
    produces: Object.freeze(['pdf']),
    icon: 'catalog-icon-organize-pdf',
  }),
  Object.freeze({
    id: 'video-convert', titleRu: 'Конвертировать видео', titleEn: 'Video converter',
    ru: '/konvertirovat-video/',
    en: '/en/video-converter/',
    accepts: Object.freeze(['video']),
    produces: Object.freeze(['video', 'audio']),
    icon: 'catalog-icon-video-convert',
  }),
  Object.freeze({
    id: 'video-to-srt', multiple: true, titleRu: 'Видео в SRT', titleEn: 'Video to SRT',
    ru: '/video-v-srt/',
    en: '/en/video-to-srt/',
    accepts: Object.freeze(['video', 'audio']),
    produces: Object.freeze(['text']),
    icon: 'catalog-icon-subtitles',
  }),
  Object.freeze({
    id: 'subtitles', titleRu: 'Синхронизация субтитров', titleEn: 'Subtitle sync',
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

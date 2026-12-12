#!/usr/bin/env node
/**
 * Stages a deployable copy of the static site for a real HTTPS origin.
 *
 * `dist/` stays the working/local copy. The command copies it to a new
 * directory (`release/site-<date>` or --out) and adds canonical URLs, mutual
 * hreflang links, sitemap.xml and robots.txt. Existing output is never
 * deleted: a non-empty directory or a symlink is refused. No hosting
 * credentials are used and nothing is published.
 *
 * Usage:
 *   node scripts/stage-release.js https://example.com --out release/site-2026-11-27
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROUTE_PAIRS = Object.freeze([
  Object.freeze({ name: 'audio-to-text', ru: '/audio-v-tekst/', en: '/en/audio-to-text/' }),
  Object.freeze({ name: 'translate-subtitles', ru: '/perevesti-subtitry/', en: '/en/translate-subtitles/' }),
  Object.freeze({ name: 'document-scanner', ru: '/skaner-dokumentov/', en: '/en/document-scanner/' }),
  Object.freeze({ name: 'id-photo', ru: '/foto-na-dokumenty/', en: '/en/id-photo-maker/' }),
  Object.freeze({ name: 'remove-background', ru: '/udalit-fon/', en: '/en/remove-background/' }),
  Object.freeze({ name: 'pdf-to-text', ru: '/pdf-v-tekst/', en: '/en/pdf-to-text/' }),
  Object.freeze({ name: 'image-to-text', ru: '/raspoznat-tekst-s-foto/', en: '/en/image-to-text/' }),
  Object.freeze({ name: 'catalog', ru: '/', en: '/en/' }),
  Object.freeze({ name: 'heic-to-jpg', ru: '/heic-v-jpg/', en: '/en/heic-to-jpg/' }),
  Object.freeze({ name: 'gifEnd', ru: '/video-v-gif/', en: '/en/video-to-gif/' }),
  Object.freeze({ name: 'compress-video', ru: '/szhat-video/', en: '/en/compress-video/' }),
  Object.freeze({ name: 'video-to-mp3', ru: '/video-v-mp3/', en: '/en/video-to-mp3/' }),
  Object.freeze({ name: 'summarize-pdf', ru: '/konspekt-pdf/', en: '/en/summarize-pdf/' }),
  Object.freeze({ name: 'translate-pdf', ru: '/perevesti-pdf/', en: '/en/translate-pdf/' }),
  Object.freeze({
    name: 'print',
    ru: '/pechat-na-a4/',
    en: '/en/print-image-on-multiple-pages/',
  }),
  Object.freeze({
    name: 'photos',
    ru: '/foto-v-pdf/',
    en: '/en/photos-to-pdf/',
  }),
  Object.freeze({
    name: 'compress',
    ru: '/szhat-foto/',
    en: '/en/batch-image-compressor/',
  }),
  Object.freeze({
    name: 'image-converter',
    ru: '/konverter-izobrazheniy/',
    en: '/en/image-converter/',
  }),
  Object.freeze({
    name: 'crop-image',
    ru: '/obrezat-foto/',
    en: '/en/crop-image/',
  }),
  Object.freeze({
    name: 'resize-image',
    ru: '/izmenit-razmer-foto/',
    en: '/en/resize-image/',
  }),
  Object.freeze({
    name: 'sign-pdf',
    ru: '/podpisat-pdf/',
    en: '/en/sign-pdf/',
  }),
  Object.freeze({
    name: 'compress-pdf',
    ru: '/szhat-pdf/',
    en: '/en/compress-pdf/',
  }),
  Object.freeze({
    name: 'remove-exif',
    ru: '/udalit-exif/',
    en: '/en/remove-exif/',
  }),
  Object.freeze({
    name: 'pdf-to-image',
    ru: '/pdf-v-jpg/',
    en: '/en/pdf-to-jpg/',
  }),
  Object.freeze({
    name: 'merge-pdf',
    ru: '/obedinit-pdf/',
    en: '/en/merge-pdf/',
  }),
  Object.freeze({
    name: 'split-pdf',
    ru: '/razdelit-pdf/',
    en: '/en/split-pdf/',
  }),
  Object.freeze({
    name: 'organize-pdf',
    ru: '/stranicy-pdf/',
    en: '/en/organize-pdf/',
  }),
  Object.freeze({
    name: 'subtitles',
    ru: '/sinhronizaciya-subtitrov/',
    en: '/en/subtitle-sync/',
  }),
  Object.freeze({
    name: 'video',
    ru: '/konvertirovat-video/',
    en: '/en/video-converter/',
  }),
  Object.freeze({
    name: 'video-srt',
    ru: '/video-v-srt/',
    en: '/en/video-to-srt/',
  }),
  Object.freeze({
    name: 'prepare-photos',
    ru: '/podgotovit-fotografii/',
    en: '/en/prepare-photos/',
  }),
  Object.freeze({
    name: 'prepare-documents',
    ru: '/podgotovit-dokumenty/',
    en: '/en/prepare-documents/',
  }),
  Object.freeze({ name: 'about', ru: '/about/', en: '/en/about/' }),
]);

export function allRoutes() {
  return ROUTE_PAIRS.flatMap((pair) => [
    { route: pair.ru, lang: 'ru', pair },
    { route: pair.en, lang: 'en', pair },
  ]);
}

export function normalizeOrigin(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new Error(
      'Укажите реальный HTTPS-адрес сайта в виде https://<ваш-домен>.',
    );
  }

  if (url.protocol !== 'https:') {
    throw new Error('Нужен HTTPS-origin: http и другие протоколы не подходят.');
  }
  if (url.username || url.password) {
    throw new Error('Не передавайте логин или пароль в адресе сайта.');
  }
  if (url.search || url.hash) {
    throw new Error('Origin не должен содержать query или fragment.');
  }
  if (url.pathname && url.pathname !== '/') {
    throw new Error(
      'Укажите только origin без пути: https://домен. Путь не поддерживается.',
    );
  }

  return url.origin;
}

export function cleanRouteToHtml(route) {
  const normalized = route.startsWith('/') ? route : `/${route}`;
  if (normalized === '/') return 'index.html';
  return `${normalized.replace(/^\/+|\/+$/g, '')}/index.html`;
}

export function absoluteUrl(origin, route) {
  return `${origin}${route.startsWith('/') ? route : `/${route}`}`;
}

export function seoTags(origin, item) {
  const pair = item.pair;
  const ruUrl = absoluteUrl(origin, pair.ru);
  const enUrl = absoluteUrl(origin, pair.en);
  const canonical = absoluteUrl(origin, item.route);

  return [
    `    <link rel="canonical" href="${canonical}">`,
    `    <link rel="alternate" hreflang="ru" href="${ruUrl}">`,
    `    <link rel="alternate" hreflang="en" href="${enUrl}">`,
    `    <link rel="alternate" hreflang="x-default" href="${ruUrl}">`,
  ].join('\n');
}

export function injectSeo(html, origin, item) {
  if (!html.includes('</head>')) {
    throw new Error(`В ${item.route} нет закрывающего тега </head>.`);
  }

  const cleaned = html
    .replace(/[ \t]*<script id="site-schema" type="application\/ld\+json">[^<]*<\/script>\s*/g, '')
    .replace(/[ \t]*<link\b[^>]*\brel=(["'])(?:canonical|alternate)\1[^>]*>\s*\n?/gi, '');

  const schema = {
    '@context': 'https://schema.org',
    '@type': { catalog: 'CollectionPage', about: 'AboutPage' }[item.pair.name] || 'WebPage',
    name: html.match(/<title>([^<]+)<\/title>/i)?.[1],
    url: absoluteUrl(origin, item.route),
    inLanguage: item.lang,
    isPartOf: {
      '@type': 'WebSite',
      '@id': origin + '/#website',
      name: 'miniServices',
      url: origin + '/',
      inLanguage: ['ru', 'en'],
    },
  };
  const json = JSON.stringify(schema).replace(/</g, '\\u003c');
  return cleaned.replace(
    /\n?[ \t]*<\/head>/,
    () => `\n${seoTags(origin, item)}\n    <script id="site-schema" type="application/ld+json">${json}</script>\n  </head>`,
  );
}

export function buildSitemap(origin) {
  const entries = allRoutes()
    .map(
      ({ route }) =>
        `  <url>\n    <loc>${absoluteUrl(origin, route)}</loc>\n  </url>`,
    )
    .join('\n');

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `${entries}\n` +
    '</urlset>\n'
  );
}

export function buildRobots(origin) {
  return (
    'User-agent: *\n' +
    'Allow: /\n\n' +
    `Sitemap: ${origin}/sitemap.xml\n`
  );
}

function normalizedForComparison(target) {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

export function outputDirectory(distDir, outDir) {
  const resolvedDist = path.resolve(distDir);
  const resolvedOut = path.resolve(outDir);
  const comparableDist = normalizedForComparison(distDir);
  const comparableOut = normalizedForComparison(outDir);

  if (
    isInside(comparableDist, comparableOut) ||
    isInside(comparableOut, comparableDist)
  ) {
    throw new Error('Папка выпуска должна быть отдельно от dist.');
  }
  return resolvedOut;
}

function readSourcePages(distDir) {
  const pages = [];
  for (const item of allRoutes()) {
    const relative = cleanRouteToHtml(item.route);
    const file = path.join(distDir, relative);
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch {
      throw new Error(`Не найден маршрут ${item.route} (${relative}).`);
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Маршрут ${item.route} (${relative}) не является файлом.`);
    }
    const html = fs.readFileSync(file, 'utf8');
    if (!html.includes('</head>')) {
      throw new Error(`В ${item.route} нет закрывающего тега </head>.`);
    }
    pages.push({ item, relative, html });
  }
  return pages;
}

function prepareOutputDirectory(destination) {
  let stat;
  try {
    stat = fs.lstatSync(destination);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.mkdirSync(destination);
    return;
  }

  if (stat.isSymbolicLink()) {
    throw new Error(
      'Папка выпуска не должна быть символической ссылкой. Укажите новую папку.',
    );
  }
  if (!stat.isDirectory()) {
    throw new Error(
      'Путь выпуска уже существует и не является папкой. Укажите новую папку.',
    );
  }
  if (fs.readdirSync(destination).length > 0) {
    throw new Error(
      'Папка выпуска уже существует и не пуста. Укажите новую папку для каждого выпуска.',
    );
  }
}

export function stageRelease({
  origin: rawOrigin,
  basePath = '',
  distDir = path.resolve('dist'),
  outDir = path.resolve('release/site'),
} = {}) {
  const origin = normalizeOrigin(rawOrigin);
  // Pages project sites live under /repository; custom domains use the root.
  if (!/^(?:\/[\w.-]+)*\/?$/.test(basePath) || basePath.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Expected a site path such as /miniServices/.');
  }
  const siteUrl = origin + basePath.replace(/\/$/, '');
  const destination = outputDirectory(distDir, outDir);

  let distStat;
  try {
    distStat = fs.statSync(path.resolve(distDir));
  } catch {
    throw new Error('Папка dist не найдена.');
  }
  if (!distStat.isDirectory()) {
    throw new Error('Путь dist не является папкой.');
  }

  const pages = readSourcePages(path.resolve(distDir));
  prepareOutputDirectory(destination);
  fs.cpSync(path.resolve(distDir), destination, { recursive: true });

  for (const { item, relative, html } of pages) {
    const file = path.join(destination, relative);
    fs.writeFileSync(file, injectSeo(html, siteUrl, item), 'utf8');
  }

  fs.writeFileSync(
    path.join(destination, 'sitemap.xml'),
    buildSitemap(siteUrl),
    'utf8',
  );
  fs.writeFileSync(
    path.join(destination, 'robots.txt'),
    buildRobots(siteUrl),
    'utf8',
  );

  return {
    origin,
    destination,
    routes: allRoutes().map((item) => absoluteUrl(siteUrl, item.route)),
    sitemap: path.join(destination, 'sitemap.xml'),
    robots: path.join(destination, 'robots.txt'),
  };
}

function parseArgs(argv) {
  const args = [...argv];
  let outDir = path.resolve('release/site');
  let basePath = '';
  const origin = args.shift();
  while (args.length) {
    const arg = args.shift();
    if (arg === '--out') {
      const value = args.shift();
      if (!value) throw new Error('После --out нужна папка.');
      outDir = path.resolve(value);
    } else if (arg === '--base-path') {
      basePath = args.shift();
      if (basePath === undefined) throw new Error('Missing --base-path value');
    } else {
      throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  if (!origin) {
    throw new Error(
      'Укажите реальный HTTPS-origin: npm run release:stage -- https://домен',
    );
  }
  return { origin, basePath, outDir };
}

function main() {
  try {
    const result = stageRelease(parseArgs(process.argv.slice(2)));
    console.log(`Выпуск подготовлен: ${result.destination}`);
    console.log(`Домен: ${result.origin}`);
    console.log(`Страниц с canonical и hreflang: ${result.routes.length}`);
    console.log(`Sitemap: ${result.sitemap}`);
    console.log(`Robots: ${result.robots}`);
    console.log('dist не изменён. Публикация не выполнялась.');
  } catch (error) {
    console.error(`Ошибка: ${error.message}`);
    process.exitCode = 1;
  }
}

const direct =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (direct) main();

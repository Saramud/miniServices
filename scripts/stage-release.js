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

export function plainText(html) {
  return String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reads visible FAQ entries from a `<section class="seo-faq">` block. The
 * same markup is rendered for people and converted to FAQPage JSON-LD at
 * release time, so the structured data can never describe hidden content.
 */
export function extractFaq(html) {
  const section = String(html).match(
    /<section\b[^>]*\bclass=(["'])[^"']*\bseo-faq\b[^"']*\1[^>]*>([\s\S]*?)<\/section>/i,
  );
  if (!section) return [];
  const entries = [];
  for (const match of section[2].matchAll(
    /<details\b[^>]*>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi,
  )) {
    const question = plainText(match[1]);
    const answer = plainText(match[2]);
    if (question && answer) entries.push({ question, answer });
  }
  return entries;
}

function catalogRoute(lang) {
  return ROUTE_PAIRS.find((pair) => pair.name === 'catalog')[lang];
}

export function breadcrumbSchema(html, origin, item) {
  if (item.pair.name === 'catalog') return null;
  const items = [
    {
      '@type': 'ListItem',
      position: 1,
      name: item.lang === 'en' ? 'All tools' : 'Все инструменты',
      item: absoluteUrl(origin, catalogRoute(item.lang)),
    },
  ];
  const name = plainText(
    html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      html.match(/<title>([^<]+)<\/title>/i)?.[1],
  );
  if (name) {
    items.push({
      '@type': 'ListItem',
      position: 2,
      name,
      item: absoluteUrl(origin, item.route),
    });
  }
  return { '@type': 'BreadcrumbList', itemListElement: items };
}

export function faqSchema(html, origin, item) {
  const entries = extractFaq(html);
  if (!entries.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    url: absoluteUrl(origin, item.route),
    inLanguage: item.lang,
    mainEntity: entries.map(({ question, answer }) => ({
      '@type': 'Question',
      name: question,
      acceptedAnswer: { '@type': 'Answer', text: answer },
    })),
  };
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
    .replace(/[ \t]*<script id="(?:site-schema|faq-schema)" type="application\/ld\+json">[^<]*<\/script>\s*/g, '')
    .replace(/[ \t]*<link\b[^>]*\brel=(["'])(?:canonical|alternate)\1[^>]*>\s*\n?/gi, '');

  const descriptionTag = html.match(
    /<meta\b[^>]*\bname=(["'])description\1[^>]*>/i,
  )?.[0];
  const description = descriptionTag?.match(
    /\bcontent=(["'])([\s\S]*?)\1/i,
  )?.[2];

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
  if (description) schema.description = plainText(description);
  const breadcrumb = breadcrumbSchema(html, origin, item);
  if (breadcrumb) schema.breadcrumb = breadcrumb;

  const json = JSON.stringify(schema).replace(/</g, '\\u003c');
  const faq = faqSchema(html, origin, item);
  const faqBlock = faq
    ? `\n    <script id="faq-schema" type="application/ld+json">${JSON.stringify(faq).replace(/</g, '\\u003c')}</script>`
    : '';
  return cleaned.replace(
    /\n?[ \t]*<\/head>/,
    () => `\n${seoTags(origin, item)}\n    <script id="site-schema" type="application/ld+json">${json}</script>${faqBlock}\n  </head>`,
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

export function build404(origin) {
  const ru = absoluteUrl(origin, '/');
  const en = absoluteUrl(origin, '/en/');
  const links = [
    [ru, 'Каталог инструментов'],
    [absoluteUrl(origin, '/szhat-foto/'), 'Сжать фото'],
    [absoluteUrl(origin, '/foto-v-pdf/'), 'Фото в PDF'],
    [absoluteUrl(origin, '/pechat-na-a4/'), 'Постер на A4'],
    [absoluteUrl(origin, '/obedinit-pdf/'), 'Объединить PDF'],
    [en, 'All tools in English'],
  ]
    .map(([href, label]) => `      <li><a href="${href}">${label}</a></li>`)
    .join('\n');

  return `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>Страница не найдена — miniServices</title>
    <link rel="icon" href="${absoluteUrl(origin, '/favicon.svg')}" type="image/svg+xml">
    <style>
      body { margin: 0; padding: 40px 20px; color: #101b33; background: #f5f7fb; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
      main { max-width: 620px; margin: 0 auto; padding: 30px; border: 1px solid #dbe1ec; border-radius: 14px; background: #fff; }
      h1 { margin: 0 0 12px; font-size: 28px; letter-spacing: -0.02em; }
      p { margin: 0 0 14px; color: #4b566b; }
      ul { margin: 18px 0 0; padding: 0; list-style: none; display: grid; gap: 8px; }
      a { color: #2451cc; font-weight: 650; }
      @media (prefers-reduced-motion: reduce) {
        img { content: url("${absoluteUrl(origin, '/miniServices.svg')}#ru-still"); }
      }
    </style>
  </head>
  <body>
    <main>
      <a href="${ru}"><img src="${absoluteUrl(origin, '/miniServices.svg')}#ru" width="160" height="32" alt="миниСервисы"></a>
      <h1>Страница не найдена</h1>
      <p>Возможно, адрес изменился или в ссылке опечатка. Вернитесь в каталог и выберите инструмент под свою задачу.</p>
      <p lang="en">Page not found. The address may have changed or the link may contain a typo. Use the catalogue to pick a tool.</p>
      <ul>
${links}
      </ul>
    </main>
  </body>
</html>
`;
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
  fs.writeFileSync(
    path.join(destination, '404.html'),
    build404(siteUrl),
    'utf8',
  );

  return {
    origin,
    destination,
    routes: allRoutes().map((item) => absoluteUrl(siteUrl, item.route)),
    sitemap: path.join(destination, 'sitemap.xml'),
    robots: path.join(destination, 'robots.txt'),
    notFound: path.join(destination, '404.html'),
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
    console.log(`404: ${result.notFound}`);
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

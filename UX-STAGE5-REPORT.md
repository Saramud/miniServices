# UX-этап 5: общая проверка

Применение ТЗ «Радикальное упрощение интерфейса miniServices» от 12 декабря
2026 года, этап 5. Раздел 22 требует проверить все инструменты, мобильные
устройства, локализацию, производительность и отсутствие регрессий. Этап
закрывает цикл из пяти шагов: пилот, простые инструменты, сложные редакторы,
каталог и общая приёмка.

## Охват проверки

- 66 RU/EN URL из `sitemap`: 29 инструментов, три сценария для документов и
  фотографий, страница «О сервисе», оба каталога.
- Viewport 320, 390 и 1280 CSS px, эмуляция touch на мобильных.
- Все страницы в пустом состоянии, а также ключевые инструменты после выбора
  файла: фото, PDF, скан, подпись, страницы PDF, субтитры, AI-документы.
- Отдельный диагностический обход `tests/browser_stage5_audit.py` снимает все
  страницы и ищет пустые оболочки, вложенные карточки, переполнение, дубли
  действий и ошибки загрузки. Скриншоты для отчёта отобраны вручную.

## Найденные и исправленные дефекты вёрстки

| Дефект | Где | Исправление |
|---|---|---|
| Пустой чёрный видеоплеер до выбора файла | «Сжать видео», «Видео в GIF», «Видео в MP3» и их EN-версии — 6 страниц | `.media-source:not([src])` скрыт; плеер появляется только после загрузки ролика |
| Тёмно-синий текст на синей кнопке выбора | те же 6 видео-страниц и 4 страницы «Конспект PDF» / «Перевести PDF» | для пустого состояния задан `--on-accent`, после выбора файла — обычный акцентный текст |
| «Очистить» видна, когда очищать нечего | 22 страницы с `#clearAll` | кнопка скрыта, пока `data-has-file` не станет `true` |
| Дублирующееся и обрезанное предложение языка | 14 страниц, где есть `#langSuggestion` | удалён повторяющийся текст; осталась одна компактная ссылка. На 320 px «Переключиться на русский» больше не превращается в «Перек…» |
| Огромная пустая textarea «Или вставьте текст» | «Конспект PDF», «Перевести PDF», их EN-версии | вторичный ввод собран в раскрывающийся блок с placeholder; поиск по исходнику показывается только при наличии текста |
| Пустая панель «Результат» до обработки | «PDF в текст» и «Разделить PDF» | оболочка результата скрыта, пока нет успешного или частично успешного результата |
| Повреждённые символы в английских страницах | 9 EN-файлов: каталог, image-converter, merge-pdf, organize-pdf, pdf-to-jpg, resize-image, split-pdf, summarize-pdf, translate-pdf | восстановлены `—`, `–`, `©`, `“…”`, `page’s` и `aria-label="RU — на русском"` |

Правки не меняют обработку файлов, модели, лимиты, handoff или URL. Все
исправления — в общих CSS, в разметке вторичных блоков и в текстах.

## Проверки

```text
npm test                                  207/207
python tests/browser_stage5.py            ok
python tests/browser_stage5_audit.py      диагностический обход без падений
python tests/browser_release.py           ok
python tests/browser_ai.py                ok
python tests/browser_media.py             ok
python tests/browser_vision.py            ok
python tests/browser_stage3.py            ok
python tests/browser_subtitle_editor.py   ok
python tests/browser_searchable_pdf.py    ok
python tests/browser_untimed_speech.py    ok
python tests/browser_recorded_speech.py   ok
python tests/browser_photo_pdf_pilot.py   ok
python tests/browser_simple_tools.py      ok
python tests/browser_stage3_complex.py    ok
python tests/browser_native_translation.py ok
python tests/browser_stage4_catalog.py    ok
Lighthouse                                66/66 URL, пороги пройдены
```

Lighthouse (локальная сборка, Chrome 158, 66 прогонов): Performance 99–100,
Accessibility 100, SEO 100 на всех страницах; LCP ≤ 1.21 s, CLS ≤ 0.076,
TBT 0 ms. `lhci assert` завершился с кодом 0: SEO = 1.0,
Accessibility ≥ 0.95, CLS ≤ 0.1, LCP ≤ 2.5 s.

`browser_stage5.py` проверяет:

- все 66 URL на 320 px и 1280 px: один видимый H1, отсутствие
  горизонтального переполнения, отсутствие ошибок страницы и ответов 4xx/5xx;
- отсутствие видимого плеера и кнопки «Очистить» до выбора файла;
- контраст кнопки выбора файла не ниже 4.5:1;
- отсутствие повреждённых символов в HTML и видимой кириллицы на EN-страницах
  вне языковой подсказки;
- появление плеера и «Очистить» после выбора видео;
- закрытый по умолчанию блок вставки текста, его раскрытие и полноширинный
  поиск по исходнику;
- отсутствие пустых панелей результата до обработки;
- компактную языковую подсказку на 320 px без обрезки;
- каталог: 29 карточек, поиск, пустая выдача, сброс и фильтр видео (4).

## Скриншоты

До:

- `design-plans/ux-stage5/before/video-empty-mobile.png`
- `design-plans/ux-stage5/before/pdf-paste-empty-desktop.png`
- `design-plans/ux-stage5/before/language-suggestion-320.png`
- `design-plans/ux-stage5/before/split-empty-result-mobile.png`
- `design-plans/ux-stage5/before/en-split-mojibake.png`

После:

- `design-plans/ux-stage5/after/video-empty-320.png`
- `design-plans/ux-stage5/after/video-loaded-mobile.png`
- `design-plans/ux-stage5/after/pdf-paste-closed-320.png`
- `design-plans/ux-stage5/after/pdf-paste-open-320.png`
- `design-plans/ux-stage5/after/ai-paste-open-mobile.png`
- `design-plans/ux-stage5/after/pdf-result-hidden-390.png`
- `design-plans/ux-stage5/after/language-suggestion-320.png`

## Оставшиеся ограничения

- Проверка выполнена в Chrome на Windows с эмуляцией viewport и touch, а не на
  физических Android/iOS-устройствах и не в Safari.
- Lighthouse измеряет локальную статическую сборку без реального хостинга,
  рекламы и сетевой задержки.
- Качество AI-ответов, распознавания речи и видео-кодеков оценивалось в
  предыдущих этапах на фиксированных примерах; этап 5 не заменяет полевые
  испытания на реальных файлах пользователей.
- Реальная печать на бумаге и официальная приёмка фото на документы
  по-прежнему не проверялись и не обещаются.

## Итог этапа

Все пять этапов ТЗ выполнены. 29 инструментов и обе локали сохранены,
локальная обработка и передача файлов не менялись. Каталог остаётся
упрощённым, рабочие экраны не содержат пустых панелей, а мобильная версия
работает от 320 CSS px без горизонтальной прокрутки.

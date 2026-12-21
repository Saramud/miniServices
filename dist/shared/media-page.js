import { bindQuickSettings } from './quick-settings.js';
import { deviceLimitBytes, deviceLimitReason } from './device-size.js';
import { initLanguage } from './lang.js';
import { isActiveView } from './nav-guard.js';
import { bindFilePicker, setToolState } from './tool-ui.js';
import { registerDestination, bindOutputAction } from './handoff.js';
import { renamedFilename, splitFilename } from './files.js';
import { registerResultAction } from './files-action.js';
import { acquireHeavyTask } from './heavy-task.js';
import { FFmpegEngine } from './ffmpeg-engine.js';
import { readMediaMetadata } from './media-metadata.js';
import { validateVideoFile, formatDuration } from '../konvertirovat-video/convert.js';
import { formatFileSize, formatMegabytes, triggerDownload } from './image-tools.js';
import { MEDIA_LIMITS, MediaError, validateMediaOptions, compressionBudget, compressionResolution, canKeepOriginal,
  buildAudioArgs, buildCompressionArgs, buildGifArgs, mediaFilename, estimateGifSize } from './media-operations.js';

if (isActiveView(import.meta.url)) {
  bindQuickSettings(document.body);
  const body = document.body;
  const en = document.documentElement.lang === 'en';
  const t = (ru, english) => en ? english : ru;
  const $ = (id) => body.querySelector(`#${id}`);
  const mode = body.dataset.mediaMode;
  const inputLimitBytes = deviceLimitBytes('video', {
    fallbackBytes: MEDIA_LIMITS.inputBytes,
  });
  const inputLimitMiB = Math.round(inputLimitBytes / 1024 ** 2);
  let file = null, result = null, meta = null, token = 0, controller = null, release = null, inputUrl = null, outputUrl = null;
  let defaultGifRange = true;
  const estimate = document.createElement('p'); estimate.className = 'help'; estimate.setAttribute('role', 'status');
  if (mode === 'gif') body.querySelector('.media-fields').append(estimate);
  const status = $('processStatus');
  const labels = {
    engine: t('Загружаем движок…', 'Loading the engine…'), probe: t('Проверяем дорожки и длительность…', 'Checking streams and duration…'),
    process: t('Обрабатываем…', 'Processing…'), output: t('Подготавливаем результат…', 'Preparing the result…'),
  };
  function resultDownloadName() {
    return result ? renamedFilename(result.name, $('resultName').value) || result.name : '';
  }
  function settings() {
    return mode === 'audio' ? { format: $('audioFormat').value, bitrate: Number($('audioBitrate').value) }
      : mode === 'compress' ? { targetMB: Number($('targetMB').value.replace(',', '.')), method: $('compressionMethod').value, crf: Number($('crf').value), resolution: $('resolution').value }
      : { start: Number($('gifStart').value.replace(',', '.')), end: Number($('gifEnd').value.replace(',', '.')), side: Number($('gifSide').value), fps: Number($('gifFps').value) };
  }
  function stop(message = '') {
    token += 1; controller?.abort(); controller = null;
    // Keep the heavy-task lease until the terminated worker has unwound.
    clearResult(); status.textContent = message; render();
  }
  function clearResult() {
    if (outputUrl) URL.revokeObjectURL(outputUrl); outputUrl = null; result = null;
    for (const media of [$('resultAudio'), $('resultVideo'), $('resultGif')]) { if (media) { media.removeAttribute('src'); if (media.load) media.load(); media.hidden = true; } }
  }
  function render(failed = false) {
    updateEstimate();
    if (mode === 'audio') $('mp3Settings').hidden = $('audioFormat').value !== 'mp3';
    if (mode === 'compress') {
      const config = settings();
      const bySize = config.method === 'limit';
      $('videoLimit').hidden = !bySize;
      $('videoQuality').hidden = bySize;
      $('crfSettings').hidden = bySize;
      const custom = !$('customLimit').hidden;
      $('customTarget').setAttribute('aria-expanded', String(custom));
      for (const preset of body.querySelectorAll('[data-target-mb]')) {
        preset.setAttribute('aria-pressed', String(!custom && Number(preset.dataset.targetMb) === config.targetMB));
      }
      $('videoSummary').textContent = [
        !bySize && !$('videoQuality').querySelector('[aria-pressed="true"]') ? `CRF ${config.crf}` : '',
        config.resolution !== 'auto' ? `${config.resolution}p` : '',
      ].filter(Boolean).join(' · ');
    }
    showSelected(Boolean(file));
    setToolState($('dropzone'), { hasFile: Boolean(file), processing: Boolean(controller), success: Boolean(result), error: failed });
    $('startBtn').disabled = !file || Boolean(controller) || Boolean(release);
    $('startBtn').classList.toggle('button--primary', !result);
    $('startBtn').classList.toggle('button--ghost', Boolean(result));
    $('startBtn').hidden = Boolean(controller);
    $('cancelBtn').hidden = !controller;
    $('processProgress').hidden = !controller;
    $('resultEmpty').hidden = Boolean(result);
    $('resultBody').hidden = !result;
    $('downloadBtn').disabled = !result;
    $('continueSpeech')?.toggleAttribute('hidden', !(result && mode === 'audio'));
    for (const control of body.querySelectorAll('[data-media-setting]')) control.disabled = Boolean(controller);
  }
  function updateEstimate() {
    if (mode !== 'gif') return;
    const range = estimateGifSize({ ...settings(), width: meta?.width, height: meta?.height });
    estimate.textContent = range ? t(`Очень грубая оценка: ${formatMegabytes(range.low, 'ru')}–${formatMegabytes(range.high, 'ru')}, около ${range.frames} кадров. Это не гарантия веса.`,
      `Very rough estimate: ${formatMegabytes(range.low, 'en')}–${formatMegabytes(range.high, 'en')}, about ${range.frames} frames. File size is not guaranteed.`)
      : t('Оценка веса появится, если браузер прочитает размеры видео. Итоговый размер проверяется после обработки.', 'A size estimate appears if the browser can read video dimensions. The actual size is checked after processing.');
  }
  function errorMessage(error) {
    const messages = {
      format: t('Выберите MOV, MP4, WebM, MKV или AVI. Декодирование конкретного кодека проверяется при запуске.', 'Choose MOV, MP4, WebM, MKV or AVI. The codec is checked when processing starts.'),
      size: t(
        `Файл должен быть не больше ${inputLimitMiB} МиБ. ${deviceLimitReason('video', { fallbackBytes: MEDIA_LIMITS.inputBytes, locale: 'ru' })}`,
        `The file must be no larger than ${inputLimitMiB} MiB. ${deviceLimitReason('video', { fallbackBytes: MEDIA_LIMITS.inputBytes, locale: 'en' })}`,
      ),
      empty: t('Файл пуст.', 'The file is empty.'),
      'no-audio': t('В этом файле нет аудиодорожки. Выберите видео со звуком.', 'This file has no audio stream. Choose a video with sound.'),
      'no-video': t('Видеодорожка не найдена. Выберите другой файл.', 'No video stream found. Choose another file.'),
      duration: t('Не удалось определить длительность. Контейнер может быть повреждён или не поддерживаться.', 'Could not determine duration. The container may be damaged or unsupported.'),
      'too-long': t('Для этой операции выберите ролик до 10 минут.', 'Choose a clip up to 10 minutes for this operation.'),
      settings: t('Проверьте параметры. Размер задаётся в МБ: 1 МБ = 1 000 000 байт.', 'Check the settings. Size is in MB: 1 MB = 1,000,000 bytes.'),
      'gif-range': t('Укажите фрагмент внутри ролика: начало ≥ 0, конец позже начала, длина не больше 10 секунд.', 'Choose a range within the clip: start ≥ 0, end after start, and no longer than 10 seconds.'),
      target: t('Не удалось уложить видео в лимит. Увеличьте размер или выберите меньшее разрешение.', 'The video could not fit the limit. Increase the target size or choose a lower resolution.'),
      'gif-size': t('GIF больше 25 МБ. Уменьшите фрагмент, размер или FPS.', 'The GIF exceeds 25 MB. Reduce the clip length, dimensions or FPS.'),
      memory: t('Не хватило памяти. Закройте тяжёлые вкладки и выберите меньший файл.', 'Not enough memory. Close resource-heavy tabs and choose a smaller file.'),
      busy: t('Во вкладке уже идёт тяжёлая обработка. Дождитесь её окончания или отмените её.', 'Another heavy task is running in this tab. Wait for it to finish or cancel it.'),
    };
    return messages[error.code || error.message] || t('Файл не обработан. Проверьте поддержку кодека, доступность локального движка и свободную память, затем повторите.', 'Processing failed. Check codec support, local engine availability and free memory, then retry.');
  }
  async function selectFile(selected) {
    stop(); file = null; meta = null;
    if (inputUrl) URL.revokeObjectURL(inputUrl); inputUrl = null;
    $('sourceVideo').removeAttribute('src'); $('sourceVideo').load();
    if (!selected) { render(); return; }
    const error = validateVideoFile(selected, { maxBytes: inputLimitBytes });
    if (error) { $('fileStatus').textContent = errorMessage({ code: error }); render(); return; }
    file = selected;
    $('fileStatus').textContent = `${file.name} · ${formatFileSize(file.size, en ? 'en' : 'ru')}`;
    inputUrl = URL.createObjectURL(file); const url = inputUrl; $('sourceVideo').src = url;
    if (mode === 'gif') { defaultGifRange = true; $('gifStart').value = '0'; $('gifEnd').value = '5'; }
    $('sourceVideo').onloadedmetadata = () => {
      if (inputUrl !== url) return;
      const duration = $('sourceVideo').duration;
      if (duration > 0 && Number.isFinite(duration)) {
        meta = { duration, width: $('sourceVideo').videoWidth, height: $('sourceVideo').videoHeight }; $('fileStatus').textContent += ` · ${formatDuration(duration)}`;
        if (mode === 'gif' && defaultGifRange) $('gifEnd').value = String(Math.min(5, duration));
        updateEstimate();
      }
    };
    render();
  }
  async function start() {
    if (!file || controller || release) return;
    const config = settings();
    try { if (meta?.duration) validateMediaOptions(mode, config, meta.duration); release = acquireHeavyTask(mode); }
    catch (error) { status.textContent = errorMessage(error); return; }
    clearResult();
    const current = ++token; const abort = new AbortController(); controller = abort;
    const unlock = release;
    const bar = $('processProgress');
    bar.removeAttribute('value');
    const engine = new FFmpegEngine({
      signal: abort.signal,
      onStage: (stage) => { if (current === token) status.textContent = labels[stage]; },
      onProgress: ({ progress }) => {
        if (current === token && progress >= 0 && progress <= 1) bar.value = progress;
      },
    });
    render();
    try {
      const source = file;
      const probe = await engine.open(source); abort.signal.throwIfAborted();
      if (mode === 'gif' && defaultGifRange) { config.end = Math.min(5, probe.duration); $('gifEnd').value = String(config.end); }
      validateMediaOptions(mode, config, probe.duration);
      if (mode === 'audio' && !probe.hasAudio) throw new MediaError('no-audio');
      if (mode !== 'audio' && !probe.hasVideo) throw new MediaError('no-video');
      let blob, unchanged = false, extension, detail;
      status.textContent = labels.process;
      if (mode === 'audio') {
        extension = config.format;
        const bytes = await engine.exec(buildAudioArgs(engine.input.path, `output.${extension}`, config), `output.${extension}`);
        blob = new Blob([bytes], { type: extension === 'mp3' ? 'audio/mpeg' : 'audio/wav' });
        detail = t('Первая аудиодорожка', 'First audio stream') + (probe.audioTracks > 1 ? t(` из ${probe.audioTracks}`, ` of ${probe.audioTracks}`) : '');
      } else if (mode === 'gif') {
        extension = 'gif';
        const bytes = await engine.exec(buildGifArgs(engine.input.path, 'output.gif', config), 'output.gif');
        if (bytes.length > MEDIA_LIMITS.gifBytes) throw new MediaError('gif-size');
        if (!/^GIF8[79]a$/.test(new TextDecoder().decode(bytes.slice(0, 6)))) throw new MediaError('decode');
        blob = new Blob([bytes], { type: 'image/gif' });
        detail = `${config.start}–${config.end} ${t('с', 's')} · ${config.fps} FPS`;
      } else {
        extension = 'mp4';
        if (canKeepOriginal(source, probe, config)) { blob = source.type === 'video/mp4' ? source : new Blob([source], { type: 'video/mp4' }); unchanged = true; }
        else {
          let previous;
          for (let attempt = 0; attempt < MEDIA_LIMITS.attempts; attempt += 1) {
            bar.removeAttribute('value');
            const quality = config.method === 'quality';
            const budget = quality ? { video: 1500000, audio: 128000 } : compressionBudget(config.targetMB * 1_000_000, probe.duration, probe.hasAudio, attempt, previous);
            const resolution = compressionResolution(config.resolution, budget.video);
            status.textContent = t(`Кодируем: попытка ${attempt + 1} из ${quality ? 1 : MEDIA_LIMITS.attempts}…`, `Encoding: attempt ${attempt + 1} of ${quality ? 1 : MEDIA_LIMITS.attempts}…`);
            const bytes = await engine.exec(buildCompressionArgs(engine.input.path, 'output.mp4', { budget, resolution, quality, crf: config.crf }), 'output.mp4');
            abort.signal.throwIfAborted();
            if (quality || bytes.length <= config.targetMB * 1_000_000) { blob = new Blob([bytes], { type: 'video/mp4' }); break; }
            previous = { video: budget.video, bytes: bytes.length };
          }
          if (!blob) throw new MediaError('target');
        }
        detail = unchanged ? t('Исходник уже соответствует условиям, сохранён без перекодирования.', 'The original already meets the conditions and was kept without re-encoding.') : t('H.264 / yuv420p; AAC при наличии звука. Качество может снизиться.', 'H.264 / yuv420p; AAC when audio exists. Quality may decrease.');
      }
      status.textContent = labels.output;
      const outputMeta = mode === 'gif' ? null : await readMediaMetadata(blob);
      abort.signal.throwIfAborted(); if (current !== token) return;
      if (blob.size > inputLimitBytes && mode === 'audio') throw new MediaError('memory');
      outputUrl = URL.createObjectURL(blob);
      const name = mediaFilename(source.name, mode === 'compress' ? 'compressed' : mode === 'gif' ? 'clip' : 'audio', extension);
      const parts = splitFilename(name);
      result = { blob, name };
      $('resultName').value = parts.base;
      $('resultExt').textContent = parts.ext;
      const dimensions = outputMeta?.width ? ` · ${outputMeta.width} × ${outputMeta.height} px` : '';
      $('resultMeta').textContent = `${formatMegabytes(source.size, en ? 'en' : 'ru')} → ${formatMegabytes(blob.size, en ? 'en' : 'ru')} · ${mode === 'gif' ? formatDuration(config.end - config.start) : formatDuration(outputMeta?.duration || probe.duration)}${dimensions} · ${detail}`;
      const player = mode === 'audio' ? $('resultAudio') : mode === 'gif' ? $('resultGif') : $('resultVideo');
      player.src = outputUrl; player.hidden = false;
      status.textContent = t('Готово. Проверьте результат и скачайте файл.', 'Ready. Review the result and download the file.');
    } catch (error) { if (current === token) { clearResult(); status.textContent = errorMessage(error); } }
    finally {
      await engine.dispose(); unlock();
      if (release === unlock) release = null;
      if (current === token) controller = null;
      render(current === token && !result);
    }
  }
  const formatLimits = t(
    `Один ролик до ${inputLimitMiB} МиБ и 10 минут. MOV, MP4, WebM, MKV или AVI при поддержке декодера. Обработка на устройстве. Движок загружается при первом запуске.`,
    `One video up to ${inputLimitMiB} MiB and 10 minutes. MOV, MP4, WebM, MKV or AVI, subject to decoder support. Processing stays on this device. The engine is downloaded on first use.`,
  );
  const helpText = $('fileHelp');
  if (helpText) helpText.textContent = formatLimits;
  const showSelected = bindFilePicker($('fileInput'), $('dropzone'), (files) => {
    if (files.length !== 1) { $('fileStatus').textContent = t('Выберите один файл.', 'Choose one file.'); return; }
    selectFile(files[0]);
  }, { deviceSize: { kind: 'video', maxBytes: MEDIA_LIMITS.inputBytes } });
  initLanguage();
  $('startBtn').addEventListener('click', start);
  $('cancelBtn').addEventListener('click', () => stop(t('Операция отменена.', 'Operation cancelled.')));
  $('clearAll').addEventListener('click', () => { selectFile(null); $('fileStatus').textContent = ''; $('fileInput').focus(); });
  $('downloadBtn').addEventListener('click', () => { if (result) triggerDownload(result.blob, resultDownloadName()); });
  $('resultName').addEventListener('blur', () => {
    if (!result) return;
    $('resultName').value = splitFilename(resultDownloadName()).base;
  });
  $('resultName').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault(); $('resultName').blur();
  });
  for (const field of body.querySelectorAll('[data-media-setting]')) field.addEventListener(field.matches('input') ? 'input' : 'change', () => stop());
  if (mode === 'gif') for (const field of body.querySelectorAll('[data-media-setting]')) field.addEventListener('input', updateEstimate);
  if (mode === 'gif') for (const id of ['gifStart', 'gifEnd']) $(id).addEventListener('input', () => { defaultGifRange = false; });
  $('customTarget')?.addEventListener('click', () => {
    $('customLimit').hidden = false;
    $('customTarget').setAttribute('aria-expanded', 'true');
    for (const preset of body.querySelectorAll('[data-target-mb]')) preset.setAttribute('aria-pressed', 'false');
    $('targetMB').focus();
    $('targetMB').select();
  });
  for (const preset of body.querySelectorAll('[data-target-mb]')) preset.addEventListener('click', () => {
    $('customLimit').hidden = true;
    $('targetMB').value = preset.dataset.targetMb;
    stop();
  });
  const getOutputs = () => result ? [{ blob: result.blob, filename: resultDownloadName(), kind: mode === 'audio' ? 'audio' : mode === 'gif' ? 'gif' : 'video', mime: result.blob.type }] : [];
  registerResultAction(getOutputs);
  bindOutputAction($('continueSpeech'), getOutputs, (message) => { status.textContent = message; });
  registerDestination(body, { hasInputs: () => Boolean(file), busy: () => Boolean(controller || release), report: (message) => { status.textContent = message; },
    acceptInputs: (files, { mode: transferMode }) => {
      if (files.length !== 1 || (file && transferMode === 'add')) { status.textContent = t('Нужен один файл. При повторной передаче выберите замену.', 'One file is required. Choose replacement when transferring again.'); return; }
      selectFile(files[0]);
    } });
  window.addEventListener('pagehide', () => { stop(); if (inputUrl) URL.revokeObjectURL(inputUrl); });
  render();
}

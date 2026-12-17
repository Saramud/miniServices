import { SCALE_FILTER, buildVideoArgs, fileExtension, MAX_INPUT_BYTES } from '../konvertirovat-video/convert.js';

export const MEDIA_LIMITS = Object.freeze({ inputBytes: MAX_INPUT_BYTES, duration: 600, gifSeconds: 10, gifBytes: 25_000_000, attempts: 3 });
export class MediaError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function parseMediaProbe(lines) {
  const text = lines.join('\n');
  const time = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const video = lines.find((line) => /Stream #.*Video:/.test(line)) || '';
  const audio = lines.find((line) => /Stream #.*Audio:/.test(line)) || '';
  const size = video.match(/[, ](\d{2,5})x(\d{2,5})(?:[ ,\[]|$)/);
  const rotation = text.match(/rotation of (-?\d+(?:\.\d+)?) degrees/);
  let width = Number(size?.[1]) || null, height = Number(size?.[2]) || null;
  if (rotation && Math.abs(Math.round(Number(rotation[1]))) % 180 === 90) [width, height] = [height, width];
  return { duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null,
    hasVideo: Boolean(video), hasAudio: Boolean(audio), width, height,
    h264: /Video: h264\b/.test(video), yuv420p: /\byuv420p(?:\b|\()/.test(video), aac: /Audio: aac\b/.test(audio),
    audioTracks: lines.filter((line) => /Stream #.*Audio:/.test(line)).length,
    mp4: /Input #0,.*(?:mov|mp4)/.test(text) };
}
export function validateMediaOptions(mode, settings, duration) {
  if (!(duration > 0) || !Number.isFinite(duration)) throw new MediaError('duration');
  if (duration > MEDIA_LIMITS.duration + 0.05) throw new MediaError('too-long');
  if (mode === 'audio') {
    if (!['mp3', 'wav'].includes(settings.format) || ![128, 192, 256].includes(settings.bitrate)) throw new MediaError('settings');
  } else if (mode === 'compress') {
    if ((settings.method === 'limit' && !(settings.targetMB >= 0.01 && settings.targetMB <= 200)) || !['auto', '1080', '720', '480'].includes(settings.resolution) || !['limit', 'quality'].includes(settings.method)) throw new MediaError('settings');
  } else if (mode === 'gif') {
    if (![320, 480, 640].includes(settings.side) || ![8, 12, 15].includes(settings.fps) ||
        !Number.isFinite(settings.start) || !Number.isFinite(settings.end) || settings.start < 0 || settings.end <= settings.start ||
        settings.end > duration + 0.001 || settings.end - settings.start > MEDIA_LIMITS.gifSeconds + 0.001) throw new MediaError('gif-range');
  }
}
export function compressionBudget(targetBytes, duration, hasAudio, attempt = 0, previous = null) {
  if (!(targetBytes > 0 && duration > 0) || !Number.isFinite(targetBytes + duration)) throw new MediaError('settings');
  const total = Math.floor(targetBytes * 8 * 0.92 / duration);
  const audio = hasAudio ? Math.min(128000, Math.max(32000, Math.floor(total * 0.18 / 1000) * 1000)) : 0;
  let video = total - audio;
  if (previous) video = Math.floor(previous.video * Math.min(0.9, targetBytes * 0.94 / previous.bytes));
  if (video < 48000 || attempt >= MEDIA_LIMITS.attempts) throw new MediaError('target');
  return { video, audio };
}
export function compressionResolution(value, bitrate) {
  return value === 'auto' ? (bitrate < 350000 ? 480 : bitrate < 1200000 ? 720 : 1080) : Number(value);
}
export function scaleForResolution(shortSide) {
  const longSide = Math.round(shortSide * 16 / 9 / 2) * 2;
  return SCALE_FILTER.replaceAll('1920', String(longSide)).replaceAll('1080', String(shortSide));
}
export function canKeepOriginal(file, probe, settings) {
  const short = settings.resolution === 'auto' ? 1080 : Number(settings.resolution);
  const long = Math.round(short * 16 / 9 / 2) * 2;
  return settings.method === 'limit' && file.size <= settings.targetMB * 1_000_000 && fileExtension(file.name) === 'mp4' &&
    probe.mp4 && probe.h264 && probe.yuv420p && (!probe.hasAudio || probe.aac) && probe.width > 0 && probe.height > 0 &&
    Math.min(probe.width, probe.height) <= short && Math.max(probe.width, probe.height) <= long && probe.width % 2 === 0 && probe.height % 2 === 0;
}
export function buildAudioArgs(input, output, { format = 'mp3', bitrate = 192 } = {}) {
  const base = buildVideoArgs(input, output, 'mp3');
  if (format === 'wav') {
    const codec = base.indexOf('-c:a'); base[codec + 1] = 'pcm_s16le';
    const rate = base.indexOf('-b:a'); base.splice(rate, 2);
    base[base.indexOf('-f') + 1] = 'wav';
  } else base[base.indexOf('-b:a') + 1] = `${bitrate}k`;
  return base;
}
export function buildCompressionArgs(input, output, { budget, resolution, quality = false, crf = 23 }) {
  const args = buildVideoArgs(input, output);
  args[args.indexOf('-vf') + 1] = scaleForResolution(resolution);
  if (quality) {
    args[args.indexOf('-crf') + 1] = String(crf);
  } else {
    const index = args.indexOf('-crf'); args.splice(index, 2, '-b:v', String(budget.video));
  }
  args[args.indexOf('-b:a') + 1] = String(budget.audio || 128000);
  return args;
}
export function buildGifArgs(input, output, { start, end, side, fps }) {
  const scale = `scale=w='min(iw,${side})':h='min(ih,${side})':force_original_aspect_ratio=decrease:flags=lanczos`;
  return ['-hide_banner', '-nostdin', '-y', '-ss', String(start), '-i', input, '-t', String(end - start),
    '-filter_complex_threads', '1', '-filter_complex', `[0:v:0]fps=${fps},${scale},split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a`,
    '-an', '-sn', '-dn', '-map_metadata', '-1', '-loop', '0', '-f', 'gif', output];
}
export function estimateGifSize({ width, height, start, end, side, fps }) {
  if (!(width > 0 && height > 0 && end > start && fps > 0 && side > 0)) return null;
  const scale = Math.min(1, side / Math.max(width, height));
  const frames = Math.ceil((end - start) * fps);
  const pixels = Math.round(width * scale) * Math.round(height * scale) * frames;
  // Deliberately broad heuristic, not a guaranteed bound: motion and palette
  // complexity dominate GIF compression. Always validate the actual output.
  return { low: Math.round(pixels * 0.03), high: Math.round(pixels * 1.6 + frames * 1024), frames };
}
export function mediaFilename(name, suffix, extension) {
  const base = String(name || 'video').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, '-').replace(/^[. -]+|[. -]+$/g, '').slice(0, 70) || 'video';
  return `${base}-${suffix}.${extension}`;
}

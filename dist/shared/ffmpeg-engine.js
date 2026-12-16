import { mountVideoInput } from './ffmpeg-input.js';
import { fileExtension } from '../konvertirovat-video/convert.js';
import { parseMediaProbe, MediaError } from './media-operations.js';

const FFMPEG_MODULE_URL = new URL('../konvertirovat-video/vendor/ffmpeg/index.js', import.meta.url).href;
const CORE_URL = new URL('../konvertirovat-video/vendor/core/ffmpeg-core.js', import.meta.url).href;
const WASM_URL = new URL('../konvertirovat-video/vendor/core/ffmpeg-core.wasm', import.meta.url).href;

export async function loadFFmpeg({ onLog = () => {}, onProgress = () => {}, onInstance = () => {}, signal } = {}) {
  signal?.throwIfAborted();
  const module = await import(FFMPEG_MODULE_URL);
  signal?.throwIfAborted();
  const ffmpeg = new module.FFmpeg();
  ffmpeg.on('log', onLog); ffmpeg.on('progress', onProgress);
  onInstance(ffmpeg);
  const stop = () => { try { ffmpeg.terminate(); } catch { /* already stopped */ } };
  signal?.addEventListener('abort', stop, { once: true });
  try { await ffmpeg.load({ coreURL: CORE_URL, wasmURL: WASM_URL }); signal?.throwIfAborted(); return ffmpeg; }
  catch (error) { stop(); throw error; }
  finally { signal?.removeEventListener('abort', stop); }
}

export class FFmpegEngine {
  constructor({ signal, onStage = () => {}, onProgress = () => {} } = {}) {
    this.onProgress = onProgress;
    this.signal = signal; this.onStage = onStage; this.logs = []; this.files = new Set();
    this.stop = () => { this.ffmpeg?.terminate(); this.ffmpeg = null; };
    signal?.addEventListener('abort', this.stop, { once: true });
  }
  async open(file) {
    this.onStage('engine');
    this.ffmpeg = await loadFFmpeg({ signal: this.signal, onInstance: (instance) => { this.ffmpeg = instance; }, onLog: ({ message }) => {
      this.logs.push(String(message || '')); if (this.logs.length > 200) this.logs.shift();
    } });
    this.signal?.throwIfAborted();
    this.onStage('probe');
    this.input = await mountVideoInput(this.ffmpeg, file, `source.${fileExtension(file.name) || 'bin'}`, '/source');
    this.logs = [];
    await this.ffmpeg.exec(['-hide_banner', '-i', this.input.path]); // Missing output is intentional: read stream metadata only.
    this.signal?.throwIfAborted();
    this.ffmpeg.on('progress', this.onProgress);
    return parseMediaProbe(this.logs);
  }
  async exec(args, output) {
    this.signal?.throwIfAborted(); this.logs = []; this.files.add(output);
    const result = await this.ffmpeg.exec(args);
    this.signal?.throwIfAborted();
    if (result !== 0) {
      const text = this.logs.join('\n');
      throw new MediaError(/memory|Cannot allocate/i.test(text) ? 'memory' : 'decode');
    }
    const bytes = await this.ffmpeg.readFile(output);
    this.signal?.throwIfAborted();
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new MediaError('empty-output');
    await this.ffmpeg.deleteFile(output); this.files.delete(output);
    return bytes;
  }
  async dispose() {
    this.signal?.removeEventListener('abort', this.stop);
    if (this.ffmpeg?.loaded) {
      for (const file of this.files) { try { await this.ffmpeg.deleteFile(file); } catch { /* failed output */ } }
      await this.input?.close();
    }
    this.stop(); this.logs = []; this.files.clear(); this.input = null;
  }
}

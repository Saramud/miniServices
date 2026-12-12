import * as ort from './vendor/vision/background/ort.all.min.mjs';
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = {
  mjs: new URL('../video-v-srt/vendor/whisper/ort-wasm-simd-threaded.jsep.mjs', import.meta.url).href,
  wasm: new URL('../video-v-srt/vendor/whisper/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href,
};
self.onmessage = async ({ data: { pixels, mode, side } }) => {
  let session;
  try {
    self.postMessage({ stage: 'model' });
    session = await ort.InferenceSession.create(new URL(`./vendor/vision/background/${mode}.onnx`, import.meta.url).href, { executionProviders: ['wasm'] });
    self.postMessage({ stage: 'inference' });
    const area = side * side, floats = new Float32Array(area * 3);
    const mean = mode === 'modnet' ? [.5, .5, .5] : [.485, .456, .406];
    const std = mode === 'modnet' ? [.5, .5, .5] : [.229, .224, .225];
    for (let i = 0; i < area; i++) for (let c = 0; c < 3; c++) floats[c * area + i] = (pixels[i * 4 + c] / 255 - mean[c]) / std[c];
    const input = new ort.Tensor('float32', floats, [1, 3, side, side]);
    let outputs;
    try { outputs = await session.run({ [session.inputNames[0]]: input }); } finally { input.dispose(); }
    const result = outputs[session.outputNames[0]], values = result.data;
    const alpha = new Uint8ClampedArray(values.length);
    let min = 0, max = 1;
    if (mode === 'u2netp') { min = Infinity; max = -Infinity; for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); } }
    for (let i = 0; i < values.length; i++) alpha[i] = Math.round(Math.max(0, Math.min(1, (values[i] - min) / Math.max(1e-6, max - min))) * 255);
    const dims = result.dims;
    for (const tensor of Object.values(outputs)) tensor.dispose();
    self.postMessage({ result: { alpha, width: dims.at(-1), height: dims.at(-2) } }, [alpha.buffer]);
  } catch { self.postMessage({ error: 'background-engine' }); }
  finally { await session?.release(); }
};

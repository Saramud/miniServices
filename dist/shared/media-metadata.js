/** Native preview metadata only; never used as a substitute for FFmpeg probing. */
export function readMediaMetadata(blob) {
  return new Promise((resolve) => {
    const media = document.createElement(blob.type.startsWith('audio/') ? 'audio' : 'video');
    const url = URL.createObjectURL(blob);
    let finished = false;
    const finish = (value) => {
      if (finished) return; finished = true; clearTimeout(timer);
      media.removeAttribute('src'); media.load(); URL.revokeObjectURL(url); resolve(value);
    };
    const timer = setTimeout(() => finish(null), 5000);
    media.preload = 'metadata';
    media.onloadedmetadata = () => finish({ duration: Number.isFinite(media.duration) ? media.duration : null, width: media.videoWidth || null, height: media.videoHeight || null });
    media.onerror = () => finish(null); media.src = url;
  });
}

/** Give FFmpeg seekable access to the File without copying it into MEMFS. */
export async function mountVideoInput(ffmpeg, file, name, directory) {
  await ffmpeg.createDir(directory);
  let mounted = false;

  async function close() {
    try {
      if (mounted) await ffmpeg.unmount(directory);
      await ffmpeg.deleteDir(directory);
    } catch {
      // Cancelling a job destroys the FFmpeg file system with the worker.
    }
  }

  try {
    mounted = await ffmpeg.mount('WORKERFS', {
      blobs: [{ name, data: file }],
    }, directory);
    if (!mounted) throw new Error('FFmpeg WORKERFS is unavailable');
    return { path: `${directory}/${name}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}

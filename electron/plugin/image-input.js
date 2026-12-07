'use strict';
// P1-3: nativeImage has no async API, but decode/resize/encode are each a single
// synchronous call that can take real time on a large screenshot. Yielding to the
// event loop with setImmediate between steps keeps the main process responsive to
// other IPC/UI work in between, even though the total CPU time is unchanged.
function yieldTick() { return new Promise(resolve => setImmediate(resolve)); }
// Preserve small lettering; resize only unusually large captures.
async function optimizeImage(nativeImage, buffer, maxSide = 4096) {
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) throw new Error('截图为空或图片无法解码，请重新截图');
  const { width, height } = image.getSize();
  if (width < 2 || height < 2) throw new Error('截图区域太小，请重新框选文字区域');
  await yieldTick();
  if (Math.max(width, height) <= maxSide) return image.toPNG();
  const ratio = maxSide / Math.max(width, height);
  const resized = image.resize({width:Math.round(width*ratio),height:Math.round(height*ratio),quality:'best'});
  await yieldTick();
  return resized.toPNG();
}
// OCR-specific: aggressive downscale + JPEG compression for faster upload.
async function optimizeOcrImage(nativeImage, buffer, maxSide = 2048) {
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) throw new Error('截图为空或图片无法解码，请重新截图');
  const { width, height } = image.getSize();
  if (width < 2 || height < 2) throw new Error('截图区域太小，请重新框选文字区域');
  const needsResize = Math.max(width, height) > maxSide;
  await yieldTick();
  const resized = needsResize
    ? image.resize({ width: Math.round(width * maxSide / Math.max(width, height)), height: Math.round(height * maxSide / Math.max(width, height)), quality: 'best' })
    : image;
  await yieldTick();
  // Try JPEG first (much smaller for photo-like screenshots); fall back to PNG for tiny images.
  const jpeg = resized.toJPEG(85);
  await yieldTick();
  return jpeg.length > 0 ? jpeg : resized.toPNG();
}
// optimizeOcrImage may hand back JPEG bytes; sniff the magic number so every
// upload path (Paddle form, OpenAI data URL, Gemini inlineData) labels it truthfully.
function imageMime(buffer){
  return buffer && buffer.length > 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF ? 'image/jpeg' : 'image/png';
}
module.exports = { optimizeImage, optimizeOcrImage, imageMime };

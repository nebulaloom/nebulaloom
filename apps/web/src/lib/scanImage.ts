import jsQR from 'jsqr';

export function decodePixels({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>) {
  return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data;
}

export function decodeFrame(source: HTMLVideoElement | ImageBitmap, canvas: HTMLCanvasElement) {
  const video = 'videoWidth' in source;
  const width = video ? source.videoWidth : source.width;
  const height = video ? source.videoHeight : source.height;
  if (!width || !height) return;
  const scale = Math.min(1, (video ? 800 : 2048) / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No canvas');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return decodePixels(ctx.getImageData(0, 0, canvas.width, canvas.height));
}

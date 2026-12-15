/*
 * Downscaling a receipt photo in the browser before it is sent to the AI (Android: EditorFiles.downscaledJpeg): the
 * image is decoded with its EXIF orientation applied, drawn on a canvas with the long edge at most RECEIPT_MAX_EDGE
 * (never enlarged) on a white background (transparent PNGs) and encoded as JPEG. Nothing leaves the browser here.
 */
import { RECEIPT_JPEG } from '@/domain/ai';
import { RECEIPT_MAX_EDGE, ReceiptFileError, scaledSize } from './receiptLogic';

const JPEG_QUALITY = 0.85;

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Some browsers do not take the options or the format; the <img> element below may still decode it.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw new ReceiptFileError(e instanceof Error ? e.message : undefined);
  }
}

/** [file] as a JPEG whose long edge is at most [maxEdge] pixels. Throws [ReceiptFileError] when it cannot be read. */
export async function downscaleToJpeg(file: Blob, maxEdge: number = RECEIPT_MAX_EDGE): Promise<Blob> {
  const image = await decode(file);
  try {
    if (image.width <= 0 || image.height <= 0) throw new ReceiptFileError('Empty image');
    const size = scaledSize(image.width, image.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ReceiptFileError('No canvas');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image.source, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, RECEIPT_JPEG, JPEG_QUALITY));
    if (!blob || blob.size === 0) throw new ReceiptFileError('JPEG encoding failed');
    return blob;
  } finally {
    image.close();
  }
}

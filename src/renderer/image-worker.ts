interface ImageHeader { width: number; height: number; mime: string; animated: boolean }
export type PixelDiffMode = 'inversion' | 'exact' | 'magnitude';
interface Input { before?: Uint8Array; after?: Uint8Array; mode?: PixelDiffMode }

const pixelLimit = 16_000_000;
const axisLimit = 16_384;
const text = (bytes: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...bytes.subarray(offset, offset + length));

export function imageHeader(bytes: Uint8Array): ImageHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (text(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') {
    let animated = false;
    for (let position = 8; position + 12 <= bytes.length;) {
      const marker = text(bytes, position + 4, 4);
      if (marker === 'acTL') { animated = true; break; }
      if (marker === 'IDAT') break;
      position += 12 + view.getUint32(position);
    }
    return { width: view.getUint32(16), height: view.getUint32(20), mime: 'image/png', animated };
  }
  if (text(bytes, 0, 6) === 'GIF87a' || text(bytes, 0, 6) === 'GIF89a') {
    let frames = 0;
    let position = 13 + ((bytes[10] & 128) ? 3 * (2 << (bytes[10] & 7)) : 0);
    while (position < bytes.length && frames < 2) {
      const marker = bytes[position++];
      if (marker === 0x2c && position + 9 <= bytes.length) {
        frames++;
        const flags = bytes[position + 8];
        position += 10 + ((flags & 128) ? 3 * (2 << (flags & 7)) : 0);
      } else if (marker === 0x21) position++;
      else break;
      while (position < bytes.length) {
        const length = bytes[position++];
        if (!length) break;
        position += length;
      }
    }
    return { width: view.getUint16(6, true), height: view.getUint16(8, true), mime: 'image/gif', animated: frames > 1 };
  }
  if (text(bytes, 0, 2) === 'BM') {
    const core = view.getUint32(14, true) === 12;
    return {
      width: core ? view.getUint16(18, true) : view.getInt32(18, true),
      height: core ? view.getUint16(20, true) : Math.abs(view.getInt32(22, true)),
      mime: 'image/bmp', animated: false,
    };
  }
  if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') {
    const chunk = text(bytes, 12, 4);
    const little24 = (offset: number) => view.getUint16(offset, true) + view.getUint8(offset + 2) * 65536;
    if (chunk === 'VP8X') {
      return { width: 1 + little24(24), height: 1 + little24(27), mime: 'image/webp', animated: !!(view.getUint8(20) & 2) };
    }
    if (chunk === 'VP8 ') {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff, mime: 'image/webp', animated: false };
    }
    if (chunk === 'VP8L') {
      const packed = view.getUint32(21, true);
      return { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff), mime: 'image/webp', animated: false };
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < bytes.length && bytes[offset++] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3), mime: 'image/jpeg', animated: false };
      }
      const length = view.getUint16(offset);
      if (length < 2) break;
      offset += length;
    }
  }
  throw new Error('The image format is unsupported or the file is corrupt.');
}

export function checkSize(width: number, height: number) {
  if (width < 1 || height < 1 || width > axisLimit || height > axisLimit || width * height > pixelLimit) {
    throw new Error('Image is too large to compare. The pixel limit is 16 megapixels per comparison.');
  }
}

async function decode(bytes?: Uint8Array) {
  if (!bytes) return undefined;
  const header = imageHeader(bytes);
  checkSize(header.width, header.height);
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: header.mime }), {
    imageOrientation: 'from-image', colorSpaceConversion: 'default',
  });
  checkSize(bitmap.width, bitmap.height);
  return { bitmap, animated: header.animated };
}

function pixels(bitmap: ImageBitmap | undefined, width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })!;
  if (bitmap) ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

interface PixelPair {
  before: Uint8ClampedArray; after: Uint8ClampedArray; width: number; height: number;
  oldSize: [number, number]; newSize: [number, number];
}

function rgbDistance(before: Uint8ClampedArray, after: Uint8ClampedArray, index: number, inverted: boolean) {
  const a = before[index + 3] / 255, b = after[index + 3] / 255;
  const r = (inverted ? 255 - before[index] : before[index]) * a - after[index] * b;
  const g = (inverted ? 255 - before[index + 1] : before[index + 1]) * a - after[index + 1] * b;
  const blue = (inverted ? 255 - before[index + 2] : before[index + 2]) * a - after[index + 2] * b;
  return Math.max(Math.abs(before[index + 3] - after[index + 3]), Math.sqrt((r * r + g * g + blue * blue) / 3));
}

function hasColorInversion({ before, after }: PixelPair) {
  let comparable = 0, inverted = 0;
  const step = Math.ceil(before.length / (4 * 4096)) * 4;
  for (let index = 0; index < before.length; index += step) {
    if (before[index + 3] !== 255 || after[index + 3] !== 255) continue;
    comparable++;
    const residual = rgbDistance(before, after, index, true);
    if (residual <= 32 && residual + 24 < rgbDistance(before, after, index, false)) inverted++;
  }
  // Keep the raw comparison unless most sampled opaque pixels fit an inversion.
  return inverted > comparable / 2;
}

function render(pair: PixelPair, mode: PixelDiffMode) {
  const { before, after, width, height, oldSize, newSize } = pair;
  const inverted = mode === 'inversion' && hasColorInversion(pair);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d')!;
  // Reuse at most one MiB of output pixels regardless of the image height.
  const rows = Math.min(height, Math.floor(262144 / width));
  const stripe = new ImageData(width, rows);
  const data = stripe.data;
  let changed = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const index = 4 * (row * width + column);
      const out = index % data.length;
      const existsBefore = column < oldSize[0] && row < oldSize[1];
      const existsAfter = column < newSize[0] && row < newSize[1];
      const a = before[index + 3], b = after[index + 3];
      const different = a !== b || (a !== 0 && (
        before[index] * a !== after[index] * b ||
        before[index + 1] * a !== after[index + 1] * b ||
        before[index + 2] * a !== after[index + 2] * b
      ));
      if (existsBefore !== existsAfter || different) changed++;
      if (existsBefore !== existsAfter) {
        const color = existsAfter ? [58, 218, 163] : [255, 116, 135];
        data[out] = color[0];
        data[out + 1] = color[1];
        data[out + 2] = color[2];
        data[out + 3] = 255;
      } else if (mode === 'magnitude') {
        data[out] = data[out + 1] = data[out + 2] = rgbDistance(before, after, index, false);
        data[out + 3] = Math.max(a, b);
      } else {
        const base = inverted ? before : after;
        const gray = 0.2126 * base[index] + 0.7152 * base[index + 1] + 0.0722 * base[index + 2];
        const strength = inverted ? Math.min(1, Math.max(0, (rgbDistance(before, after, index, true) - 18) / 62))
          : Number(different);
        data[out] = gray + (252 - gray) * strength;
        data[out + 1] = gray + (192 - gray) * strength;
        data[out + 2] = gray + (83 - gray) * strength;
        data[out + 3] = Math.max(a, b) * 0.55 * (1 - strength) + 255 * strength;
      }
    }
    if ((row + 1) % rows === 0 || row + 1 === height) {
      context.putImageData(stripe, 0, row - row % rows);
    }
  }
  return { bitmap: canvas.transferToImageBitmap(), changed, inverted, mode };
}

async function compare({ before: beforeBytes, after: afterBytes, mode = 'exact' }: Input) {
  const [before, after] = await Promise.all([decode(beforeBytes), decode(afterBytes)]);
  const oldSize: [number, number] = [before?.bitmap.width ?? 0, before?.bitmap.height ?? 0];
  const newSize: [number, number] = [after?.bitmap.width ?? 0, after?.bitmap.height ?? 0];
  const width = Math.max(oldSize[0], newSize[0]), height = Math.max(oldSize[1], newSize[1]);
  checkSize(width, height);
  const pair = { before: pixels(before?.bitmap, width, height), after: pixels(after?.bitmap, width, height),
    width, height, oldSize, newSize };
  const { bitmap, changed, inverted } = render(pair, mode);
  const frames = [before?.bitmap, after?.bitmap, bitmap];
  self.postMessage({ frames, width, height, oldSize, newSize, changed, inverted, mode,
    animated: [before?.animated, after?.animated] }, { transfer: frames.filter(frame => frame !== undefined) });
  return pair;
}

if (typeof self !== 'undefined') {
  let pair: PixelPair | undefined;
  self.onmessage = async ({ data }: MessageEvent<Input | { render: PixelDiffMode }>) => {
    try {
      if ('render' in data) {
        if (!pair) return;
        const { bitmap, mode, inverted } = render(pair, data.render);
        self.postMessage({ bitmap, mode, inverted }, { transfer: [bitmap] });
      } else {
        pair = await compare(data);
      }
    } catch (error) {
      self.postMessage({
        error: error instanceof RangeError ? 'The image header is incomplete or corrupt.' : (error as Error).message,
      });
    }
  };
}

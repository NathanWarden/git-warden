import { checkSize, tileSize, type PreviewRegion } from './image-geometry';
interface ImageHeader { width: number; height: number; mime: string; animated: boolean }
export type PixelDiffMode = 'inversion' | 'exact' | 'magnitude';
type Source = Uint8Array | ImageBitmap | ImageData;
interface Input { before?: Source; after?: Source }
export interface ImageInfo {
  width: number; height: number; changed: number; inverted: boolean;
  oldSize: [number, number]; newSize: [number, number]; animated: [boolean, boolean];
}
export interface PreviewRequest { region: PreviewRegion; mode: PixelDiffMode | 'wipe'; reuseSources?: boolean }
export interface PreviewReply extends PreviewRequest { frames: (ImageData | undefined)[] }

const text = (bytes: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...bytes.subarray(offset, offset + length));

export function imageHeader(bytes: Uint8Array): ImageHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (text(bytes, 4, 4) === 'ftyp') {
    // AVIF stores spatial extents in meta/iprp/ipco. Check each property before decoding.
    let width = 0, height = 0, animated = false, avif = false;
    function boxes(start: number, end: number, depth: number) {
      for (let i = start; i + 8 <= end;) {
        const length = view.getUint32(i) || end - i;
        if (length < 8 || i + length > end) throw new Error('Invalid AVIF box length.');
        const type = text(bytes, i + 4, 4);
        if (depth === 0 && type === 'ftyp') {
          for (let j = i + 8; j + 4 <= i + length; j += 4) {
            if (j === i + 12) continue;
            const brand = text(bytes, j, 4);
            animated ||= brand === 'avis';
            avif ||= brand === 'avif' || animated;
          }
        } else if (type === ['meta', 'iprp', 'ipco'][depth]) {
          boxes(i + (depth === 0 ? 12 : 8), i + length, depth + 1);
        } else if (depth === 3 && type === 'ispe' && length >= 20) {
          width = view.getUint32(i + 12);
          height = view.getUint32(i + 16);
          checkSize(width, height);
        }
        i += length;
      }
    }
    boxes(0, bytes.length, 0);
    if (avif && width) return { width, height, mime: 'image/avif', animated };
  }
  if (view.byteLength >= 22 && view.getUint32(0) === 0x00000100 && view.getUint16(4, true) === 1) {
    return { width: bytes[6] || 256, height: bytes[7] || 256, mime: 'image/x-icon', animated: false };
  }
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

async function decode(bytes?: Source) {
  if (!bytes) return undefined;
  if (bytes instanceof ImageBitmap) return { bitmap: bytes, animated: false };
  if (bytes instanceof ImageData) return { bitmap: await createImageBitmap(bytes), animated: false };
  const header = imageHeader(bytes);
  checkSize(header.width, header.height);
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: header.mime }), {
    imageOrientation: 'from-image', colorSpaceConversion: 'default',
  });
  return { bitmap, animated: header.animated };
}

// Reuse one software surface for both decodes. Only the source arrays survive the readback.
function readPair(before?: ImageBitmap, after?: ImageBitmap): PixelPair {
  const oldSize: [number, number] = [before?.width ?? 0, before?.height ?? 0];
  const newSize: [number, number] = [after?.width ?? 0, after?.height ?? 0];
  const width = Math.max(oldSize[0], newSize[0]), height = Math.max(oldSize[1], newSize[1]);
  checkSize(width, height);
  const scratch = new OffscreenCanvas(width, height);
  const context = scratch.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })!;
  function read(bitmap?: ImageBitmap) {
    if (!bitmap) return new Uint8ClampedArray(width * height * 4);
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  }
  try {
    return { before: read(before), after: read(after), width, height, oldSize, newSize };
  } finally {
    scratch.width = scratch.height = 0;
  }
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

function different(before: Uint8ClampedArray, after: Uint8ClampedArray, index: number) {
  const a = before[index + 3], b = after[index + 3];
  return a !== b || (a !== 0 && (before[index] !== after[index] ||
    before[index + 1] !== after[index + 1] || before[index + 2] !== after[index + 2]));
}

function countChanges(pair: PixelPair) {
  const { before, after, width, height, oldSize, newSize } = pair;
  let changed = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((x < oldSize[0] && y < oldSize[1]) !== (x < newSize[0] && y < newSize[1]) ||
          different(before, after, 4 * (y * width + x))) changed++;
    }
  }
  return changed;
}

// Average premultiplied colors in each preview cell, preserving transparent padding on resized images.
function sourceFrame(source: Uint8ClampedArray, stride: number, region: PreviewRegion, height: number) {
  const frame = new ImageData(region.width, region.height);
  const data = frame.data;
  const fullSize = stride === region.fullWidth && height === region.fullHeight;
  for (let row = 0; row < region.height; row++) {
    const y = region.y + row;
    if (fullSize) {
      const start = 4 * (stride * y + region.x);
      data.set(source.subarray(start, start + region.width * 4), row * region.width * 4);
      continue;
    }
    const top = Math.floor(y * height / region.fullHeight), bottom = Math.floor((y + 1) * height / region.fullHeight);
    for (let column = 0; column < region.width; column++) {
      const x = region.x + column;
      const left = Math.floor(x * stride / region.fullWidth), right = Math.floor((x + 1) * stride / region.fullWidth);
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let j = top; j < bottom; j++) {
        for (let i = 4 * (j * stride + left), end = i + 4 * (right - left); i < end; i += 4) {
          const a = source[i + 3];
          red += source[i] * a;
          green += source[i + 1] * a;
          blue += source[i + 2] * a;
          alpha += a;
        }
      }
      if (!alpha) continue;
      const out = 4 * (row * region.width + column);
      data[out] = red / alpha;
      data[out + 1] = green / alpha;
      data[out + 2] = blue / alpha;
      data[out + 3] = alpha / ((right - left) * (bottom - top));
    }
  }
  return frame;
}

// Keep the strongest difference in a cell so isolated edits remain visible at fit scale.
function differenceFrame(pair: PixelPair, request: PreviewRequest, inverted: boolean, base: ImageData | undefined,
  baseX = 0, baseY = 0) {
  const { before, after, width, height, oldSize, newSize } = pair;
  const { region, mode } = request;
  const frame = new ImageData(region.width, region.height);
  const data = frame.data;
  // At native resolution the original pixels can supply the gray background directly.
  const native = region.fullWidth === width && region.fullHeight === height;
  const colors = native ? (inverted ? before : after) : base?.data;
  for (let row = 0; row < region.height; row++) {
    const y = row + region.y;
    const top = Math.floor(y * height / region.fullHeight), bottom = Math.floor((y + 1) * height / region.fullHeight);
    for (let column = 0; column < region.width; column++) {
      const x = column + region.x;
      const left = Math.floor(x * width / region.fullWidth), right = Math.floor((x + 1) * width / region.fullWidth);
      const out = 4 * (row * region.width + column);
      let strength = 0, area = 0, alpha = 0;
      for (let j = top; j < bottom; j++) {
        for (let i = left; i < right; i++) {
          const inOld = i < oldSize[0] && j < oldSize[1];
          const inNew = i < newSize[0] && j < newSize[1];
          if (inOld !== inNew) { area = inNew ? 1 : -1; continue; }
          const index = 4 * (j * width + i);
          if (mode === 'magnitude') {
            strength = Math.max(strength, rgbDistance(before, after, index, false));
            alpha = Math.max(alpha, before[index + 3], after[index + 3]);
          } else if (inverted) {
            strength = Math.max(strength, Math.min(1, (rgbDistance(before, after, index, true) - 18) / 62));
          } else if (different(before, after, index)) strength = 1;
        }
      }
      if (area) {
        data[out] = area > 0 ? 58 : 255;
        data[out + 1] = area > 0 ? 218 : 116;
        data[out + 2] = area > 0 ? 163 : 135;
        data[out + 3] = 255;
      } else if (mode === 'magnitude') {
        data[out] = data[out + 1] = data[out + 2] = strength;
        data[out + 3] = alpha;
      } else if (colors) {
        const pixel = native ? 4 * (y * width + x) : 4 * ((row + baseY) * base!.width + column + baseX);
        const gray = 0.2126 * colors[pixel] + 0.7152 * colors[pixel + 1] + 0.0722 * colors[pixel + 2];
        data[out] = gray + (252 - gray) * strength;
        data[out + 1] = gray + (192 - gray) * strength;
        data[out + 2] = gray + (83 - gray) * strength;
        data[out + 3] = colors[pixel + 3] * 0.55 * (1 - strength) + 255 * strength;
      }
    }
  }
  return frame;
}

// The source pixels are already resident. Cache only the expensive mask tiles (4 MiB maximum).
function tiledMask(source: Comparison, request: PreviewRequest, inverted: boolean, base?: ImageData) {
  const { region, mode } = request;
  const { fullWidth, fullHeight, width, height } = region;
  const output = new ImageData(width, height);
  const tiles = source.tiles;
  for (let y = 0; y < height; y += tileSize) {
    for (let x = 0; x < width; x += tileSize) {
      const tile = { x: region.x + x, y: region.y + y, fullWidth, fullHeight,
        width: Math.min(tileSize, width - x), height: Math.min(tileSize, height - y) };
      const key = JSON.stringify([mode, tile]);
      let frame = tiles.get(key);
      if (frame) tiles.delete(key);
      else {
        frame = differenceFrame(source.pair, { mode, region: tile }, inverted, base, x, y);
        if (tiles.size >= 64) tiles.delete(tiles.keys().next().value!);
      }
      tiles.set(key, frame);
      for (let row = 0; row < tile.height; row++) {
        const start = row * tile.width * 4;
        output.data.set(frame.data.subarray(start, start + tile.width * 4), ((y + row) * width + x) * 4);
      }
    }
  }
  return output;
}

// One reduced view per comparison. Two sources and at most three masks fit in 5 MiB.
interface ReducedView {
  width: number; height: number;
  before?: ImageData; after?: ImageData;
  masks: Partial<Record<PixelDiffMode, ImageData>>;
}

function render(source: Comparison, request: PreviewRequest) {
  const { pair, inverted: inversion } = source;
  const { region, mode, reuseSources } = request;
  const inverted = mode === 'inversion' && inversion;
  const { width, height, fullWidth, fullHeight } = region;
  if (width === fullWidth && height === fullHeight && width * height <= 512 * 512 &&
      (width < pair.width || height < pair.height)) {
    let view = source.reduced;
    if (!view || view.width !== width || view.height !== height) {
      view = source.reduced = {
        width, height, masks: {},
        before: pair.oldSize[0] ? sourceFrame(pair.before, pair.width, region, pair.height) : undefined,
        after: pair.newSize[0] ? sourceFrame(pair.after, pair.width, region, pair.height) : undefined,
      };
    }
    const key = mode === 'inversion' && !inverted ? 'exact' : mode;
    const diff = key === 'wipe' ? undefined : view.masks[key] ??=
      differenceFrame(pair, request, inverted, inverted ? view.before : view.after);
    // Structured clone keeps the small buffers available when returning from a zoom.
    const frames = reuseSources ? [undefined, undefined, diff] : [view.before, view.after, diff];
    self.postMessage({ ...request, frames });
    return;
  }
  // Only a scaled mask needs a resampled background when the sources are already on screen.
  const needsBase = mode !== 'magnitude' && mode !== 'wipe' &&
    (fullWidth !== pair.width || fullHeight !== pair.height);
  const before = pair.oldSize[0] && (!reuseSources || (needsBase && inverted))
    ? sourceFrame(pair.before, pair.width, region, pair.height) : undefined;
  const after = pair.newSize[0] && (!reuseSources || (needsBase && !inverted))
    ? sourceFrame(pair.after, pair.width, region, pair.height) : undefined;
  const base = inverted ? before : after;
  const diff = mode === 'wipe' ? undefined : width === fullWidth && height === fullHeight
    ? differenceFrame(pair, request, inverted, base) : tiledMask(source, request, inverted, base);
  const frames = reuseSources ? [undefined, undefined, diff] : [before, after, diff];
  self.postMessage({ ...request, frames }, { transfer: frames.flatMap(frame => frame ? [frame.data.buffer] : []) });
}

async function compare({ before: beforeBytes, after: afterBytes }: Input) {
  const before = await decode(beforeBytes);
  let after: Awaited<ReturnType<typeof decode>>;
  let pair: PixelPair;
  try {
    after = await decode(afterBytes);
    pair = readPair(before?.bitmap, after?.bitmap);
  } finally {
    before?.bitmap.close();
    after?.bitmap.close();
  }
  const { width, height, oldSize, newSize } = pair;
  const inverted = hasColorInversion(pair);
  const info: ImageInfo = { width, height, oldSize, newSize, changed: countChanges(pair), inverted,
    animated: [!!before?.animated, !!after?.animated] };
  self.postMessage(info);
  return { pair, inverted, tiles: new Map<string, ImageData>() };
}

interface Comparison { pair: PixelPair; inverted: boolean; reduced?: ReducedView; tiles: Map<string, ImageData> }
let source: Comparison | undefined;
self.onmessage = async ({ data }: MessageEvent<Input | PreviewRequest>) => {
  try {
    if ('region' in data) {
      if (source) render(source, data);
    } else source = await compare(data);
  } catch (error) {
    self.postMessage({
      error: error instanceof RangeError ? 'The image header is incomplete or corrupt.' : (error as Error).message,
    });
  }
};

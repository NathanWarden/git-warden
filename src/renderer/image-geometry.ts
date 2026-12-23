export const tileSize = 128;
export interface PreviewRegion {
  x: number; y: number; width: number; height: number;
  fullWidth: number; fullHeight: number;
}

// The grid is anchored to the whole image. Panning never changes how pixels are sampled.
export function previewRegion(width: number, height: number, scale: number, density: number,
  left: number, top: number, viewportWidth: number, viewportHeight: number, previous?: PreviewRegion): PreviewRegion {
  function axis(size: number, offset: number, viewport: number) {
    const full = Math.min(size, Math.max(1, Math.ceil(size * scale * density)));
    const ratio = full / (size * scale);
    // Align requests and overscan by one block so small scrolls can reuse the previous region.
    const block = tileSize;
    const start = Math.max(0, Math.floor(offset * ratio / block) - 1) * block;
    const end = Math.min(full, (Math.ceil((offset + viewport) * ratio / block) + 1) * block);
    return { full, start, length: end - start };
  }
  const horizontal = axis(width, Math.max(0, Math.min(left, width * scale - viewportWidth)), viewportWidth);
  const vertical = axis(height, Math.max(0, Math.min(top, height * scale - viewportHeight)), viewportHeight);
  // Keep the current tiles until the viewport approaches an interior edge.
  function covers(start: number, length: number, full: number, offset: number, viewport: number, size: number) {
    const ratio = full / (size * scale);
    const margin = tileSize / 2;
    return (start === 0 || start + margin <= offset * ratio) &&
      (start + length === full || start + length - margin >= (offset + viewport) * ratio);
  }
  if (previous && horizontal.full === previous.fullWidth && vertical.full === previous.fullHeight &&
      covers(previous.x, previous.width, horizontal.full, left, viewportWidth, width) &&
      covers(previous.y, previous.height, vertical.full, top, viewportHeight, height)) return previous;
  return {
    x: horizontal.start, y: vertical.start, width: horizontal.length, height: vertical.length,
    fullWidth: horizontal.full, fullHeight: vertical.full,
  };
}

export function checkSize(width: number, height: number) {
  if (width < 1 || height < 1 || width > 16_384 || height > 16_384 || width * height > 16_000_000) {
    throw new Error('Image is too large to compare. The pixel limit is 16 megapixels per comparison.');
  }
}

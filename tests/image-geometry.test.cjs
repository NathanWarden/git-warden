const test = require('node:test');
const assert = require('node:assert/strict');
const { previewRegion } = require('../dist/image-geometry.cjs');

test('fit uses physical pixels, preserving the full source for small images', () => {
  const fit = previewRegion(3072, 1536, 0.125, 2, 0, 0, 384, 192);
  assert.deepEqual(fit, { x: 0, y: 0, width: 768, height: 384, fullWidth: 768, fullHeight: 384 });
  const tiny = previewRegion(4, 1, 8, 2, 0, 0, 600, 400);
  assert.equal(tiny.width, 4);
  assert.equal(tiny.height, 1);
});

test('zoomed regions include the visible pixels at both edges, even with stale scroll offsets', () => {
  for (const scale of [0.17, 0.51, 1, 1.25, 8]) {
    for (const density of [1, 1.25, 2]) {
      for (const offset of [-3, 0, 257, 900, 1e6]) {
        const tile = previewRegion(3071, 1537, scale, density, offset, offset, 400, 230);
        for (const [size, length, start, full, viewport] of [
          [3071, tile.width, tile.x, tile.fullWidth, 400],
          [1537, tile.height, tile.y, tile.fullHeight, 230],
        ]) {
          const left = Math.max(0, Math.min(offset, size * scale - viewport));
          const ratio = full / (size * scale);
          assert.ok(start >= 0 && start <= left * ratio);
          assert.ok(length > 0 && length + start <= full);
          assert.ok(start + length >= Math.min(full, (left + viewport) * ratio) - 1e-6);
          assert.ok(length < viewport * ratio + 512);
          if (scale >= 1) assert.equal(full, size);
        }
      }
    }
  }
});

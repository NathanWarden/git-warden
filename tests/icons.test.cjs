const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { iconChoices } = require('../dist/icons.cjs');

function icon(...sizes) {
  const bytes = Buffer.from(readFileSync('assets/icon.ico'));
  const directory = Buffer.from(bytes);
  bytes.writeUInt16LE(sizes.length, 4);
  sizes.forEach((size, index) => {
    const i = Array.from({ length: directory.readUInt16LE(4) }, (_, j) => 6 + j * 16)
      .find(offset => (directory[offset] || 256) === size);
    directory.copy(bytes, 6 + index * 16, i, i + 16);
  });
  return bytes;
}

test('selects the largest shared size and preserves added and removed entries', () => {
  const { initial, choices } = iconChoices(icon(16, 32, 256), icon(128, 32, 16));
  assert.equal(initial.size, '32 × 32');
  assert.deepEqual(choices.map(item => item.size), ['256 × 256', '128 × 128', '32 × 32', '16 × 16']);
  assert.equal(choices[0].after, undefined);
  assert.equal(choices[1].before, undefined);
  assert.equal(iconChoices(icon(16), icon(32)).initial.size, '32 × 32');
  assert.equal(iconChoices(undefined, icon(16, 256)).initial.size, '256 × 256');
});

test('corrupt payloads only invalidate the affected entry', () => {
  const bytes = icon(16, 32);
  bytes.writeUInt32LE(0xffffffff, 18);
  const { initial, choices } = iconChoices(bytes);
  assert.throws(() => choices[1].before.decode(), /corrupt/);
  assert.equal(initial.before.decode()[0], 0x89);
  assert.throws(() => iconChoices(bytes.subarray(0, 10)), /corrupt/);
});

test('reads ICNS PNG chunks and deduplicates matching pixel sizes', () => {
  const bytes = readFileSync('assets/icon.icns');
  const { choices } = iconChoices(undefined, bytes);
  assert.deepEqual(choices.map(item => item.after.decode().readUInt32BE(16)), [1024, 512, 256, 128, 64, 32]);
  assert.throws(() => iconChoices(bytes.subarray(0, 50)), /corrupt/);
});

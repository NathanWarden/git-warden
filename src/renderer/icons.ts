interface Entry {
  size: string;
  area: number;
  hotspot?: string;
  decode: () => Uint8Array | ImageData;
}

function invalid(): never { throw new Error('The icon directory is incomplete or corrupt.'); }

// Chrome decodes both PNG and Windows bitmap icons, but otherwise chooses a size itself.
function windowsIcons(bytes: Uint8Array, view: DataView) {
  const type = view.getUint16(2, true);
  const count = view.getUint16(4, true);
  const end = 6 + count * 16;
  if (view.getUint16(0) || (type !== 1 && type !== 2) || !count || end > bytes.length) invalid();
  const entries = new Map<string, Entry>();
  for (let i = 6; i < end; i += 16) {
    const width = bytes[i] || 256, height = bytes[i + 1] || 256;
    const size = width + ' × ' + height;
    const offset = view.getUint32(i + 12, true), length = view.getUint32(i + 8, true);
    const x = view.getUint16(i + 4, true), y = view.getUint16(i + 6, true);
    if (entries.has(size)) continue;
    entries.set(size, {
      size, area: width * height, hotspot: type === 2 ? x + ', ' + y : undefined,
      decode() {
        if (offset < end || length < 8 || offset + length > bytes.length) invalid();
        const payload = bytes.subarray(offset, offset + length);
        if (payload[0] === 0x89) return payload;
        const icon = new Uint8Array(22 + length);
        icon.set([0, 0, 1, 0, 1, 0]);
        icon.set(bytes.subarray(i, i + 16), 6);
        if (type === 2) icon.fill(0, 10, 14); // CUR stores hotspot coordinates in place of planes and depth.
        new DataView(icon.buffer).setUint32(18, 22, true);
        icon.set(payload, 22);
        return icon;
      },
    });
  }
  return entries;
}

const icnsSizes: Record<string, number> = {
  ic04: 16, ic05: 32, ic06: 64,
  icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024,
  ic11: 32, ic12: 64, ic13: 256, ic14: 512,
  is32: 16, il32: 32, ih32: 48, it32: 128,
};

// Older Mac icons store each color plane as literal runs (0..127) or repeated bytes
// (128..255). Alpha is either the first plane or a separate 8-bit mask.
function macPixels(side: number, data: Uint8Array, argb: boolean, mask?: Uint8Array) {
  const pixels = side * side;
  if (mask && mask.length !== pixels) invalid();
  const rgba = new Uint8ClampedArray(pixels * 4);
  let offset = argb ? 4 : 0;
  if (!argb) {
    for (let i = 0; i < pixels; i++) rgba[i * 4 + 3] = mask?.[i] ?? 255;
    if (data.length === pixels * 4) {
      for (let i = 0; i < rgba.length; i += 4) rgba.set(data.subarray(i + 1, i + 4), i);
      return new ImageData(rgba, side);
    }
  }
  for (const channel of argb ? [3, 0, 1, 2] : [0, 1, 2]) {
    let written = 0;
    while (written < pixels) {
      if (offset >= data.length) invalid();
      const run = data[offset++];
      const count = run < 128 ? run + 1 : run - 125;
      if (written + count > pixels || offset + (run < 128 ? count : 1) > data.length) invalid();
      const value = data[offset];
      if (run >= 128) offset++;
      for (let i = 0; i < count; i++) rgba[4 * written++ + channel] = run < 128 ? data[offset++] : value;
    }
  }
  return new ImageData(rgba, side);
}

function directory(bytes?: Uint8Array) {
  if (!bytes) return new Map<string, Entry>();
  if (bytes.length < 8) invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x69636e73) return windowsIcons(bytes, view);
  if (view.getUint32(4) !== bytes.length) invalid();
  const entries = new Map<string, Entry>();
  const masks = new Map<string, Uint8Array>();
  for (let i = 8; i < bytes.length;) {
    if (i + 8 > bytes.length) invalid();
    const tag = String.fromCharCode(...bytes.subarray(i, i + 4));
    const length = view.getUint32(i + 4);
    if (length < 8 || i + length > bytes.length) invalid();
    const side = icnsSizes[tag];
    const payload = bytes.subarray(i + 8, i + length);
    if (/^[slht]8mk$/.test(tag)) masks.set(tag[0], payload);
    if (side) {
      const size = side + ' × ' + side;
      if (!entries.has(size) || payload[0] === 0x89) {
        entries.set(size, { size, area: side * side, decode: () => {
          if (payload[0] === 0x89) return payload;
          if (String.fromCharCode(...payload.subarray(0, 4)) === 'ARGB') return macPixels(side, payload, true);
          if (tag.endsWith('32')) {
            return macPixels(side, tag === 'it32' ? payload.subarray(4) : payload, false, masks.get(tag[1]));
          }
          throw new Error('Unsupported ICNS encoding at ' + size + '.');
        } });
      }
    }
    i += length;
  }
  if (!entries.size) throw new Error('No supported images in this ICNS file.');
  return entries;
}

export function iconChoices(before?: Uint8Array, after?: Uint8Array) {
  const old = directory(before), next = directory(after);
  const choices = [...new Map([...old, ...next]).values()]
    .sort((a, b) => b.area - a.area)
    .map(({ size }) => ({ size, before: old.get(size), after: next.get(size) }));
  return { choices, initial: choices.find(item => item.before && item.after) ?? choices[0] };
}

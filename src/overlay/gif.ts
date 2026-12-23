export interface DecodedGifFrame {
  pixels: Uint8ClampedArray;
  delayMs: number;
}

export interface DecodedGif {
  width: number;
  height: number;
  frames: DecodedGifFrame[];
}

function readSubBlocks(bytes: Uint8Array, pos: number): { data: Uint8Array; next: number } {
  const parts: Uint8Array[] = [];
  let total = 0;
  let cursor = pos;
  while (cursor < bytes.length) {
    const size = bytes[cursor++];
    if (size === 0) break;
    if (cursor + size > bytes.length) throw new Error('Truncated GIF block');
    parts.push(bytes.subarray(cursor, cursor + size));
    total += size;
    cursor += size;
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.length;
  }
  return { data, next: cursor };
}

function lzwDecode(minCodeSize: number, data: Uint8Array, pixelCount: number): Uint8Array {
  if (minCodeSize < 2 || minCodeSize > 11) throw new Error('Invalid GIF LZW code size');
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const out = new Uint8Array(pixelCount);
  let outPos = 0;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let prev: Uint8Array | null = null;
  const dict: Array<Uint8Array | undefined> = new Array(4096);
  for (let i = 0; i < clearCode; i++) dict[i] = Uint8Array.of(i);

  let bitPos = 0;
  const totalBits = data.length * 8;
  const readCode = (): number => {
    if (bitPos + codeSize > totalBits) return -1;
    let code = 0;
    for (let i = 0; i < codeSize; i++) {
      const bitIndex = bitPos + i;
      const byte = data[bitIndex >> 3];
      code |= ((byte >> (bitIndex & 7)) & 1) << i;
    }
    bitPos += codeSize;
    return code;
  };

  while (outPos < pixelCount) {
    const code = readCode();
    if (code < 0 || code === eoiCode) break;
    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      nextCode = eoiCode + 1;
      prev = null;
      continue;
    }
    let entry: Uint8Array | undefined;
    if (code < nextCode && dict[code]) {
      entry = dict[code];
    } else if (code === nextCode && prev) {
      entry = new Uint8Array(prev.length + 1);
      entry.set(prev);
      entry[prev.length] = prev[0];
    } else {
      break;
    }
    if (!entry) break;
    for (let i = 0; i < entry.length && outPos < pixelCount; i++) out[outPos++] = entry[i];
    if (prev && nextCode < 4096) {
      const combined = new Uint8Array(prev.length + 1);
      combined.set(prev);
      combined[combined.length - 1] = entry[0];
      dict[nextCode++] = combined;
      if (nextCode === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = entry;
  }
  return out;
}

/**
 * Decodes an animated GIF into full-canvas RGBA frames (handles LZW,
 * transparency, interlacing and frame disposal methods 0-3). Runs in the
 * offscreen document without relying on browser image animation timers.
 */
export function decodeGif(bytes: Uint8Array): DecodedGif {
  if (bytes.length < 13) throw new Error('Not a GIF');
  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw new Error('Not a GIF');
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  if (!width || !height) throw new Error('Invalid GIF dimensions');

  const packed = bytes[10];
  let pos = 13;
  let globalPalette: Uint8Array | null = null;
  if (packed & 0x80) {
    const size = 1 << ((packed & 7) + 1);
    if (pos + size * 3 > bytes.length) throw new Error('Truncated GIF palette');
    globalPalette = bytes.subarray(pos, pos + size * 3);
    pos += size * 3;
  }

  let canvas = new Uint8ClampedArray(width * height * 4);
  const frames: DecodedGifFrame[] = [];
  let disposal = 0;
  let transparentIndex = -1;
  let delayCs = 0;

  while (pos < bytes.length) {
    const block = bytes[pos++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      if (pos >= bytes.length) break;
      const label = bytes[pos++];
      if (label === 0xf9) {
        const size = bytes[pos++];
        if (size >= 4 && pos + size <= bytes.length) {
          const flags = bytes[pos];
          disposal = (flags >> 2) & 7;
          delayCs = bytes[pos + 1] | (bytes[pos + 2] << 8);
          transparentIndex = flags & 1 ? bytes[pos + 3] : -1;
        }
        pos += size;
        if (bytes[pos] === 0) pos++;
        else pos = readSubBlocks(bytes, pos).next;
      } else {
        pos = readSubBlocks(bytes, pos).next;
      }
      continue;
    }
    if (block !== 0x2c) throw new Error('Unsupported GIF block');
    if (pos + 9 > bytes.length) throw new Error('Truncated GIF image');

    const left = bytes[pos] | (bytes[pos + 1] << 8);
    const top = bytes[pos + 2] | (bytes[pos + 3] << 8);
    const iw = bytes[pos + 4] | (bytes[pos + 5] << 8);
    const ih = bytes[pos + 6] | (bytes[pos + 7] << 8);
    const imagePacked = bytes[pos + 8];
    pos += 9;
    let palette = globalPalette;
    if (imagePacked & 0x80) {
      const size = 1 << ((imagePacked & 7) + 1);
      if (pos + size * 3 > bytes.length) throw new Error('Truncated GIF palette');
      palette = bytes.subarray(pos, pos + size * 3);
      pos += size * 3;
    }
    const interlaced = Boolean(imagePacked & 0x40);
    if (pos >= bytes.length) throw new Error('Truncated GIF image');
    const minCodeSize = bytes[pos++];
    const sub = readSubBlocks(bytes, pos);
    pos = sub.next;
    if (!palette || iw <= 0 || ih <= 0) throw new Error('Invalid GIF image');

    const indices = lzwDecode(minCodeSize, sub.data, iw * ih);
    const previous = disposal === 3 ? canvas.slice() : null;
    const rowMap = new Int32Array(ih);
    if (!interlaced) {
      for (let y = 0; y < ih; y++) rowMap[y] = y;
    } else {
      let row = 0;
      for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) {
        for (let y = start; y < ih; y += step) rowMap[row++] = y;
      }
    }

    for (let y = 0; y < ih; y++) {
      const destRow = top + rowMap[y];
      if (destRow < 0 || destRow >= height) continue;
      for (let x = 0; x < iw; x++) {
        const destX = left + x;
        if (destX < 0 || destX >= width) continue;
        const index = indices[y * iw + x];
        if (index === transparentIndex) continue;
        const colorOffset = index * 3;
        if (colorOffset + 2 >= palette.length) continue;
        const out = (destRow * width + destX) * 4;
        canvas[out] = palette[colorOffset];
        canvas[out + 1] = palette[colorOffset + 1];
        canvas[out + 2] = palette[colorOffset + 2];
        canvas[out + 3] = 255;
      }
    }
    frames.push({ pixels: canvas.slice(), delayMs: delayCs > 0 ? delayCs * 10 : 100 });

    if (disposal === 2) {
      for (let y = 0; y < ih; y++) {
        const destRow = top + y;
        if (destRow < 0 || destRow >= height) continue;
        for (let x = 0; x < iw; x++) {
          const destX = left + x;
          if (destX < 0 || destX >= width) continue;
          const out = (destRow * width + destX) * 4;
          canvas[out] = 0;
          canvas[out + 1] = 0;
          canvas[out + 2] = 0;
          canvas[out + 3] = 0;
        }
      }
    } else if (disposal === 3 && previous) {
      canvas = previous;
    }
    disposal = 0;
    transparentIndex = -1;
    delayCs = 0;
  }

  if (frames.length === 0) throw new Error('GIF has no frames');
  return { width, height, frames };
}

export interface ParsedVint {
  value: number;
  length: number;
  unknown: boolean;
}

export function parseVint(bytes: Uint8Array, pos: number, isId = false): ParsedVint {
  if (pos >= bytes.length) throw new Error('Unexpected end of WebM');
  const first = bytes[pos];
  if (first === 0) throw new Error('Invalid EBML vint');
  let length = 1;
  let mask = 0x80;
  while ((first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (pos + length > bytes.length) throw new Error('Truncated EBML vint');
  let value = isId ? first : first & (mask - 1);
  let allOnes = !isId && (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[pos + i];
    if (bytes[pos + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: allOnes };
}

/** Sequential, bounded-memory reader over a File/Blob (large recordings). */
export class BlobReader {
  private buffer = new Uint8Array(0);
  private bufferStart = 0;
  private lastProgress = 0;
  private readonly chunkSize: number;
  pos = 0;

  constructor(
    private readonly blob: Blob,
    private readonly onProgress?: (fraction: number) => void,
    chunkSize = 4 * 1024 * 1024,
  ) {
    this.chunkSize = chunkSize;
  }

  get size(): number {
    return this.blob.size;
  }

  private report(): void {
    if (!this.onProgress) return;
    const fraction = Math.min(1, Math.max(0, this.pos / Math.max(1, this.blob.size)));
    if (fraction - this.lastProgress >= 0.01 || fraction >= 1) {
      this.lastProgress = fraction;
      this.onProgress(fraction);
    }
  }

  async ensure(n: number): Promise<void> {
    const offset = this.pos - this.bufferStart;
    if (offset < 0 || offset + n > this.buffer.length) {
      if (this.pos >= this.blob.size) throw new Error('Unexpected end of WebM');
      const want = Math.max(this.chunkSize, n);
      const end = Math.min(this.blob.size, this.pos + want);
      this.buffer = new Uint8Array(await this.blob.slice(this.pos, end).arrayBuffer());
      this.bufferStart = this.pos;
      this.report();
      if (n > this.buffer.length) throw new Error('Unexpected end of WebM');
    }
  }

  async readBytes(n: number): Promise<Uint8Array> {
    if (n === 0) return new Uint8Array(0);
    await this.ensure(n);
    const offset = this.pos - this.bufferStart;
    const out = this.buffer.slice(offset, offset + n);
    this.pos += n;
    return out;
  }

  /** Returns a view of the next n bytes without advancing or allocating. */
  async peek(n: number): Promise<Uint8Array> {
    if (n === 0) return new Uint8Array(0);
    await this.ensure(n);
    const offset = this.pos - this.bufferStart;
    return this.buffer.subarray(offset, offset + n);
  }

  async readVint(isId = false): Promise<ParsedVint> {
    await this.ensure(1);
    let index = this.pos - this.bufferStart;
    const first = this.buffer[index];
    if (first === 0) throw new Error('Invalid EBML vint');
    let length = 1;
    let mask = 0x80;
    while ((first & mask) === 0) {
      mask >>= 1;
      length++;
    }
    await this.ensure(length);
    index = this.pos - this.bufferStart;
    const head = this.buffer[index];
    let value = isId ? head : head & (mask - 1);
    let allOnes = !isId && (head & (mask - 1)) === mask - 1;
    for (let i = 1; i < length; i++) {
      const byte = this.buffer[index + i];
      value = value * 256 + byte;
      if (byte !== 0xff) allOnes = false;
    }
    this.pos += length;
    return { value, length, unknown: allOnes };
  }

  skip(n: number): void {
    this.pos += n;
  }

  setPos(pos: number): void {
    this.pos = pos;
  }
}

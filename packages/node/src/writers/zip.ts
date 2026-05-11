import { createReadStream } from 'node:fs';
import type { ArchiveWriterOptions, MaterializedArchiveEntry } from './types.js';
import { throwIfAborted } from './types.js';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const GENERAL_PURPOSE_FLAGS = 0x0808;
const VERSION_NEEDED = 20;

export function createLocalFileHeader(name: Buffer, method: number): Buffer {
  const header = Buffer.alloc(30 + name.byteLength);

  header.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(GENERAL_PURPOSE_FLAGS, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(0, 18);
  header.writeUInt32LE(0, 22);
  header.writeUInt16LE(name.byteLength, 26);
  header.writeUInt16LE(0, 28);
  name.copy(header, 30);

  return header;
}

export async function* readEntryChunks(
  entry: MaterializedArchiveEntry,
  options: ArchiveWriterOptions,
  onSourceData: (data: Uint8Array) => void
): AsyncGenerator<Uint8Array> {
  if (entry.sourceData !== undefined) {
    throwIfAborted(options.signal);
    options.stats.bytesRead += entry.sourceData.byteLength;
    onSourceData(entry.sourceData);
    yield entry.sourceData;
    return;
  }

  if (entry.sourcePath === undefined) {
    throw new Error(`Archive file entry is missing a source path: ${entry.archivePath}`);
  }

  for await (const chunk of createReadStream(entry.sourcePath, { signal: options.signal })) {
    throwIfAborted(options.signal);

    const data = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;

    options.stats.bytesRead += data.byteLength;
    onSourceData(data);
    yield data;
  }
}

function toUint8Array(chunk: string | Buffer): Uint8Array {
  return typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
}

export class Crc32 {
  #value = 0xffffffff;

  update(data: Uint8Array): void {
    for (const byte of data) {
      this.#value = CRC32_TABLE[(this.#value ^ byte) & 0xff]! ^ (this.#value >>> 8);
    }
  }

  digest(): number {
    return (this.#value ^ 0xffffffff) >>> 0;
  }
}

const CRC32_TABLE = createCrc32Table();

function createCrc32Table(): readonly number[] {
  const table: number[] = [];

  for (let index = 0; index < 256; index += 1) {
    let value = index;

    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }

    table[index] = value >>> 0;
  }

  return table;
}

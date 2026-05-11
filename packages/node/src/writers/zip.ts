import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import type { ArchivePlan } from '@abcd/archiver-core';
import type { ArchiveWriterOptions, MaterializedArchiveEntry } from './types.js';
import { throwIfAborted } from './types.js';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const GENERAL_PURPOSE_FLAGS = 0x0808;
const VERSION_NEEDED = 20;
const METHOD_STORE = 0;

interface ZipEntryRecord {
  readonly archivePath: string;
  readonly compressedSize: number;
  readonly crc32: number;
  readonly localHeaderOffset: number;
  readonly name: Buffer;
  readonly uncompressedSize: number;
}

export function createZipStream(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: ArchiveWriterOptions
): Readable {
  return Readable.from(writeZip(plan, entries, options));
}

async function* writeZip(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: ArchiveWriterOptions
): AsyncGenerator<Uint8Array> {
  const startTime = Date.now();
  const records: ZipEntryRecord[] = [];

  emitProgress(plan, entries, options, startTime, 'writing');

  for (const entry of entries) {
    throwIfAborted(options.signal);

    const name = Buffer.from(entry.archivePath, 'utf8');
    const localHeaderOffset = options.stats.bytesWritten;

    yield emitChunk(createLocalFileHeader(name, METHOD_STORE), options);

    const crc32 = new Crc32();
    let uncompressedSize = 0;
    let compressedSize = 0;

    for await (const chunk of readEntryChunks(entry, options, (data) => {
      crc32.update(data);
      uncompressedSize += data.byteLength;
    })) {
      compressedSize += chunk.byteLength;
      yield emitChunk(chunk, options);
    }

    const checksum = crc32.digest();

    yield emitChunk(createDataDescriptor(checksum, compressedSize, uncompressedSize), options);
    records.push({
      archivePath: entry.archivePath,
      compressedSize,
      crc32: checksum,
      localHeaderOffset,
      name,
      uncompressedSize
    });

    options.stats.entriesProcessed += 1;
    emitProgress(plan, entries, options, startTime, 'writing', entry.archivePath);
  }

  emitProgress(plan, entries, options, startTime, 'complete');
}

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

function createDataDescriptor(crc32: number, compressedSize: number, uncompressedSize: number): Buffer {
  const descriptor = Buffer.alloc(16);

  descriptor.writeUInt32LE(DATA_DESCRIPTOR_SIGNATURE, 0);
  descriptor.writeUInt32LE(crc32, 4);
  descriptor.writeUInt32LE(compressedSize, 8);
  descriptor.writeUInt32LE(uncompressedSize, 12);

  return descriptor;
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

function emitChunk(chunk: Uint8Array, options: ArchiveWriterOptions): Uint8Array {
  options.stats.bytesWritten += chunk.byteLength;
  return chunk;
}

function emitProgress(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: ArchiveWriterOptions,
  startTime: number,
  phase: 'writing' | 'complete',
  currentEntry?: string
): void {
  options.onProgress?.({
    bytesRead: options.stats.bytesRead,
    bytesWritten: options.stats.bytesWritten,
    currentEntry,
    elapsedMs: Date.now() - startTime,
    entriesProcessed: options.stats.entriesProcessed,
    phase,
    totalEntries: entries.length
  });
}

class Crc32 {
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

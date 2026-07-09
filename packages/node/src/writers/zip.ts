import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { createDeflateRaw, constants as zlibConstants } from 'node:zlib';
import type { ArchivePlan, CompressionLevel } from '@abcd/archiver-core';
import type { ArchiveWriterOptions, MaterializedArchiveEntry } from './types.js';
import { throwIfAborted } from './types.js';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const CENTRAL_DIRECTORY_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const GENERAL_PURPOSE_FLAGS = 0x0808;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const VERSION_NEEDED = 20;
const VERSION_MADE_BY_UNIX = 0x031e;
const DOS_EPOCH_DATE = 0x0021;
const DOS_EPOCH_TIME = 0;
const UNIX_REGULAR_FILE_TYPE = 0o100000;
const ZIP_MAX_UINT32 = 0xffffffff;
const ZIP_MAX_UINT16 = 0xffff;

interface ZipCentralDirectoryRecord {
  readonly archivePath: string;
  readonly compressedSize: number;
  readonly crc32: number;
  readonly dosDate: number;
  readonly dosTime: number;
  readonly localHeaderOffset: number;
  readonly method: number;
  readonly mode: number;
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
  const records: ZipCentralDirectoryRecord[] = [];
  const method = compressionMethod(plan.compression);

  emitProgress(plan, entries, options, startTime, 'writing');

  for (const entry of entries) {
    throwIfAborted(options.signal);

    const name = Buffer.from(entry.archivePath, 'utf8');
    assertZipUint16(name.byteLength, `ZIP entry path is too long: ${entry.archivePath}`);

    const { dosDate, dosTime } = toDosDateTime(entry.modifiedAt, plan.deterministic);
    const localHeaderOffset = options.stats.bytesWritten;

    assertZipUint32(localHeaderOffset, 'ZIP archive requires ZIP64 because a local header offset is too large.');
    yield emitChunk(createLocalFileHeader(name, method, dosDate, dosTime), options);

    const crc32 = new Crc32();
    let uncompressedSize = 0;
    let compressedSize = 0;

    for await (const chunk of compressEntry(plan, entry, method, options, (data) => {
      crc32.update(data);
      uncompressedSize += data.byteLength;
    })) {
      compressedSize += chunk.byteLength;
      yield emitChunk(chunk, options);
    }

    assertZipUint32(uncompressedSize, `ZIP entry requires ZIP64 because it is too large: ${entry.archivePath}`);
    assertZipUint32(compressedSize, `ZIP entry requires ZIP64 because it is too large: ${entry.archivePath}`);

    const checksum = crc32.digest();

    yield emitChunk(createDataDescriptor(checksum, compressedSize, uncompressedSize), options);
    records.push({
      archivePath: entry.archivePath,
      compressedSize,
      crc32: checksum,
      dosDate,
      dosTime,
      localHeaderOffset,
      method,
      mode: entry.mode,
      name,
      uncompressedSize
    });

    options.stats.entriesProcessed += 1;
    emitProgress(plan, entries, options, startTime, 'writing', entry.archivePath);
  }

  const centralDirectoryOffset = options.stats.bytesWritten;

  assertZipUint32(centralDirectoryOffset, 'ZIP archive requires ZIP64 because the central directory offset is too large.');

  for (const record of records) {
    yield emitChunk(createCentralDirectoryHeader(record), options);
  }

  const centralDirectorySize = options.stats.bytesWritten - centralDirectoryOffset;

  assertZipUint32(centralDirectorySize, 'ZIP archive requires ZIP64 because the central directory is too large.');
  assertZipUint16(records.length, 'ZIP archive requires ZIP64 because it has too many entries.');
  yield emitChunk(createEndOfCentralDirectory(records.length, centralDirectorySize, centralDirectoryOffset), options);
  emitProgress(plan, entries, options, startTime, 'complete');
}

export function createLocalFileHeader(name: Buffer, method: number, dosDate: number, dosTime: number): Buffer {
  const header = Buffer.alloc(30 + name.byteLength);

  header.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(GENERAL_PURPOSE_FLAGS, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(dosTime, 10);
  header.writeUInt16LE(dosDate, 12);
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

function createCentralDirectoryHeader(record: ZipCentralDirectoryRecord): Buffer {
  const header = Buffer.alloc(46 + record.name.byteLength);

  header.writeUInt32LE(CENTRAL_DIRECTORY_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_MADE_BY_UNIX, 4);
  header.writeUInt16LE(VERSION_NEEDED, 6);
  header.writeUInt16LE(GENERAL_PURPOSE_FLAGS, 8);
  header.writeUInt16LE(record.method, 10);
  header.writeUInt16LE(record.dosTime, 12);
  header.writeUInt16LE(record.dosDate, 14);
  header.writeUInt32LE(record.crc32, 16);
  header.writeUInt32LE(record.compressedSize, 20);
  header.writeUInt32LE(record.uncompressedSize, 24);
  header.writeUInt16LE(record.name.byteLength, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(((UNIX_REGULAR_FILE_TYPE | (record.mode & 0o777)) << 16) >>> 0, 38);
  header.writeUInt32LE(record.localHeaderOffset, 42);
  record.name.copy(header, 46);

  return header;
}

function createEndOfCentralDirectory(entryCount: number, centralDirectorySize: number, centralDirectoryOffset: number): Buffer {
  const header = Buffer.alloc(22);

  header.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  header.writeUInt16LE(0, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(entryCount, 8);
  header.writeUInt16LE(entryCount, 10);
  header.writeUInt32LE(centralDirectorySize, 12);
  header.writeUInt32LE(centralDirectoryOffset, 16);
  header.writeUInt16LE(0, 20);

  return header;
}

function compressionMethod(level: CompressionLevel | undefined): number {
  return level === 'store' || level === 0 ? METHOD_STORE : METHOD_DEFLATE;
}

function toDosDateTime(date: Date, deterministic: boolean): { readonly dosDate: number; readonly dosTime: number } {
  if (deterministic) {
    return {
      dosDate: DOS_EPOCH_DATE,
      dosTime: DOS_EPOCH_TIME
    };
  }

  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);

  return {
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
    dosTime: (hours << 11) | (minutes << 5) | seconds
  };
}

function deflateLevel(level: CompressionLevel | undefined): number {
  if (typeof level === 'number') {
    return Math.max(zlibConstants.Z_NO_COMPRESSION, Math.min(zlibConstants.Z_BEST_COMPRESSION, Math.trunc(level)));
  }

  switch (level) {
    case 'fastest':
      return zlibConstants.Z_BEST_SPEED;
    case 'fast':
      return 3;
    case 'best':
      return zlibConstants.Z_BEST_COMPRESSION;
    case 'balanced':
    case 'store':
    case undefined:
      return zlibConstants.Z_DEFAULT_COMPRESSION;
  }
}

async function* compressEntry(
  plan: ArchivePlan,
  entry: MaterializedArchiveEntry,
  method: number,
  options: ArchiveWriterOptions,
  onSourceData: (data: Uint8Array) => void
): AsyncGenerator<Uint8Array> {
  if (method === METHOD_STORE) {
    yield* readEntryChunks(entry, options, onSourceData);
    return;
  }

  const source = Readable.from(readEntryChunks(entry, options, onSourceData));
  const deflater = createDeflateRaw({ level: deflateLevel(plan.compression) });

  const abort = () => {
    const reason = options.signal?.reason;
    source.destroy(reason);
    deflater.destroy(reason);
  };

  if (options.signal !== undefined) {
    options.signal.addEventListener('abort', abort, { once: true });
  }

  try {
    source.pipe(deflater);

    for await (const chunk of deflater) {
      throwIfAborted(options.signal);
      yield toUint8Array(chunk);
    }
  } finally {
    if (options.signal !== undefined) {
      options.signal.removeEventListener('abort', abort);
    }
  }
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

function toUint8Array(chunk: string | Buffer): Uint8Array {
  return typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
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

function assertZipUint32(value: number, message: string): void {
  if (!Number.isInteger(value) || value < 0 || value > ZIP_MAX_UINT32) {
    throw new Error(message);
  }
}

function assertZipUint16(value: number, message: string): void {
  if (!Number.isInteger(value) || value < 0 || value > ZIP_MAX_UINT16) {
    throw new Error(message);
  }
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

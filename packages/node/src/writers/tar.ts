import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import type { ArchivePlan } from '@abcd/archiver-core';
import type { ArchiveWriterOptions, MaterializedArchiveEntry } from './types.js';
import { throwIfAborted } from './types.js';

const BLOCK_SIZE = 512;

export function createTarStream(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: ArchiveWriterOptions
): Readable {
  return Readable.from(writeTar(plan, entries, options));
}

async function* writeTar(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: ArchiveWriterOptions
): AsyncGenerator<Uint8Array> {
  const startTime = Date.now();

  emitProgress(plan, entries, options, startTime, 'writing');

  for (const entry of entries) {
    throwIfAborted(options.signal);
    yield emitChunk(createHeader(entry), options);

    if (entry.sourceData !== undefined) {
      options.stats.bytesRead += entry.sourceData.byteLength;
      yield emitChunk(entry.sourceData, options);
    } else {
      for await (const chunk of createReadStreamForEntry(entry, options.signal)) {
        throwIfAborted(options.signal);
        const data = toUint8Array(chunk);
        options.stats.bytesRead += data.byteLength;
        yield emitChunk(data, options);
      }
    }

    const padding = paddingFor(entry.size);

    if (padding > 0) {
      yield emitChunk(Buffer.alloc(padding), options);
    }

    options.stats.entriesProcessed += 1;
    emitProgress(plan, entries, options, startTime, 'writing', entry.archivePath);
  }

  yield emitChunk(Buffer.alloc(BLOCK_SIZE * 2), options);
  emitProgress(plan, entries, options, startTime, 'complete');
}

function createReadStreamForEntry(entry: MaterializedArchiveEntry, signal: AbortSignal | undefined): Readable {
  if (entry.sourcePath === undefined) {
    throw new Error(`Archive file entry is missing a source path: ${entry.archivePath}`);
  }

  return createReadStream(entry.sourcePath, { signal });
}

function createHeader(entry: MaterializedArchiveEntry): Buffer {
  const header = Buffer.alloc(BLOCK_SIZE, 0);
  const pathParts = splitPath(entry.archivePath);

  writeString(header, pathParts.name, 0, 100);
  writeOctal(header, entry.mode, 100, 8);
  writeOctal(header, 0, 108, 8);
  writeOctal(header, 0, 116, 8);
  writeOctal(header, entry.size, 124, 12);
  writeOctal(header, Math.floor(entry.modifiedAt.getTime() / 1000), 136, 12);
  header.fill(0x20, 148, 156);
  writeString(header, '0', 156, 1);
  writeString(header, 'ustar', 257, 6);
  writeString(header, '00', 263, 2);
  writeString(header, pathParts.prefix, 345, 155);

  let checksum = 0;

  for (const byte of header) {
    checksum += byte;
  }

  writeChecksum(header, checksum);
  return header;
}

function splitPath(path: string): { readonly name: string; readonly prefix: string } {
  if (Buffer.byteLength(path) <= 100) {
    return { name: path, prefix: '' };
  }

  const segments = path.split('/');

  for (let index = segments.length - 1; index > 0; index -= 1) {
    const name = segments.slice(index).join('/');
    const prefix = segments.slice(0, index).join('/');

    if (Buffer.byteLength(name) <= 100 && Buffer.byteLength(prefix) <= 155) {
      return { name, prefix };
    }
  }

  throw new Error(`TAR entry path is too long for ustar format: ${path}`);
}

function writeString(header: Buffer, value: string, offset: number, length: number): void {
  if (Buffer.byteLength(value) > length) {
    throw new Error(`TAR header value is too long: ${value}`);
  }

  header.write(value, offset, length, 'utf8');
}

function writeOctal(header: Buffer, value: number, offset: number, length: number): void {
  const octal = value.toString(8).padStart(length - 1, '0');

  if (octal.length >= length) {
    throw new Error(`TAR numeric value is too large: ${value}`);
  }

  header.write(`${octal}\0`, offset, length, 'ascii');
}

function writeChecksum(header: Buffer, checksum: number): void {
  const octal = checksum.toString(8).padStart(6, '0');
  header.write(`${octal}\0 `, 148, 8, 'ascii');
}

function paddingFor(size: number): number {
  const remainder = size % BLOCK_SIZE;
  return remainder === 0 ? 0 : BLOCK_SIZE - remainder;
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

function toUint8Array(chunk: string | Buffer): Uint8Array {
  return typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
}

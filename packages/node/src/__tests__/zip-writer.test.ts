import { inflateRaw } from 'node:zlib';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createArchiver, nodeBackendCapabilities } from '../index.js';

const inflateRawAsync = promisify(inflateRaw);
const tempDirectories: string[] = [];

describe('Node ZIP writer', () => {
  afterEach(async () => {
    await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
  });

  it('writes deflated text entries to a valid ZIP filesystem output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.zip');
    const progressEvents: string[] = [];

    const result = await createArchiver()
      .format('zip')
      .addText('hello', { modifiedAt: new Date(Date.UTC(2026, 4, 15, 3, 10, 20)), name: 'content.txt' })
      .onProgress((event) => progressEvents.push(event.phase))
      .output(outputPath);

    const archive = await readFile(outputPath);
    const entries = await parseZip(archive);

    expect(entries).toEqual([
      {
        content: 'hello',
        method: 8,
        mode: 0o644,
        name: 'content.txt',
        size: 5
      }
    ]);
    expect(result).toMatchObject({
      bytesRead: 5,
      bytesWritten: archive.byteLength,
      entries: 1,
      format: 'zip',
      outputPath
    });
    expect(progressEvents).toContain('writing');
    expect(progressEvents.at(-1)).toBe('complete');
    expect(nodeBackendCapabilities.formats).toContain('zip');
  });

  it('returns a readable stored ZIP stream', async () => {
    const stream = await createArchiver()
      .format('zip', { compression: 'store' })
      .addText('streamed', { name: 'stream.txt' })
      .stream();
    const archive = await collectStream(stream);

    expect(await parseZip(archive)).toEqual([
      {
        content: 'streamed',
        method: 0,
        mode: 0o644,
        name: 'stream.txt',
        size: 8
      }
    ]);
  });

  it('streams file entries into ZIP output', async () => {
    const tempDirectory = await createTempDirectory();
    const sourcePath = join(tempDirectory, 'source.txt');
    const outputPath = join(tempDirectory, 'files.zip');

    await writeFile(sourcePath, 'from disk');

    await createArchiver().format('zip').addFile(sourcePath, { mode: 0o600, name: 'nested/source.txt' }).output(outputPath);

    expect(await parseZip(await readFile(outputPath))).toEqual([
      {
        content: 'from disk',
        method: 8,
        mode: 0o600,
        name: 'nested/source.txt',
        size: 9
      }
    ]);
  });

  it('uses deterministic ZIP timestamps when requested', async () => {
    const stream = await createArchiver()
      .format('zip', { compression: 'store' })
      .addText('stable', { name: 'stable.txt' })
      .deterministic()
      .stream();
    const archive = await collectStream(stream);
    const centralDirectory = readFirstCentralDirectoryHeader(archive);

    expect(centralDirectory.dosDate).toBe(0x0021);
    expect(centralDirectory.dosTime).toBe(0);
  });

  it('encodes UTC DOS timestamps for zip entries', async () => {
    const archiveDate = new Date(Date.UTC(2026, 4, 15, 3, 10, 20));
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'timestamps.zip');

    await createArchiver()
      .format('zip', { compression: 'store' })
      .addText('timestamps', { modifiedAt: archiveDate, name: 'timestamps.txt' })
      .output(outputPath);

    const centralDirectory = readFirstCentralDirectoryHeader(await readFile(outputPath));

    expect(readDosDateTime(centralDirectory)).toEqual({
      day: archiveDate.getUTCDate(),
      hour: archiveDate.getUTCHours(),
      minute: archiveDate.getUTCMinutes(),
      month: archiveDate.getUTCMonth() + 1,
      second: Math.floor(archiveDate.getUTCSeconds() / 2) * 2,
      year: archiveDate.getUTCFullYear()
    });
  });
});

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'archiver-node-'));

  tempDirectories.push(directory);
  return directory;
}

async function collectStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

interface ParsedZipEntry {
  readonly name: string;
  readonly method: number;
  readonly mode: number;
  readonly size: number;
  readonly content: string;
}

interface CentralDirectoryHeader {
  readonly compressedSize: number;
  readonly dosDate: number;
  readonly dosTime: number;
  readonly localHeaderOffset: number;
  readonly method: number;
  readonly mode: number;
  readonly name: string;
  readonly uncompressedSize: number;
}

async function parseZip(archive: Buffer): Promise<ParsedZipEntry[]> {
  const centralDirectory = readCentralDirectory(archive);
  const entries: ParsedZipEntry[] = [];

  for (const record of centralDirectory) {
    const localHeaderOffset = record.localHeaderOffset;
    const localNameLength = archive.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = archive.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressedData = archive.subarray(dataStart, dataStart + record.compressedSize);
    const content = record.method === 8
      ? await inflateRawAsync(compressedData)
      : compressedData;

    entries.push({
      content: content.toString('utf8'),
      method: record.method,
      mode: record.mode,
      name: record.name,
      size: record.uncompressedSize
    });
  }

  return entries;
}

function readFirstCentralDirectoryHeader(archive: Buffer): CentralDirectoryHeader {
  const [first] = readCentralDirectory(archive);

  if (first === undefined) {
    throw new Error('ZIP archive has no central directory records.');
  }

  return first;
}

function readCentralDirectory(archive: Buffer): CentralDirectoryHeader[] {
  const endOffset = findEndOfCentralDirectory(archive);
  const entryCount = archive.readUInt16LE(endOffset + 10);
  const centralDirectoryOffset = archive.readUInt32LE(endOffset + 16);
  const records: CentralDirectoryHeader[] = [];
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory header.');
    }

    const method = archive.readUInt16LE(offset + 10);
    const dosTime = archive.readUInt16LE(offset + 12);
    const dosDate = archive.readUInt16LE(offset + 14);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const mode = archive.readUInt32LE(offset + 38) >>> 16;
    const localHeaderOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');

    records.push({
      compressedSize,
      dosDate,
      dosTime,
      localHeaderOffset,
      method,
      mode,
      name,
      uncompressedSize
    });

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return records;
}

function readDosDateTime(header: CentralDirectoryHeader): {
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly month: number;
  readonly second: number;
  readonly year: number;
} {
  return {
    day: header.dosDate & 0b11111,
    hour: header.dosTime >>> 11,
    minute: (header.dosTime >>> 5) & 0b111111,
    month: (header.dosDate >>> 5) & 0b1111,
    second: (header.dosTime & 0b11111) * 2,
    year: 1980 + (header.dosDate >>> 9)
  };
}

function findEndOfCentralDirectory(archive: Buffer): number {
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      return offset;
    }
  }

  throw new Error('ZIP archive is missing an end of central directory record.');
}

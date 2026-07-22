import { createHash } from 'node:crypto';
import { gunzipSync, inflateRaw } from 'node:zlib';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createArchiver, rustBackendCapabilities } from '../index.js';

const inflateRawAsync = promisify(inflateRaw);
const tempDirectories: string[] = [];

describe('Rust backend wrapper', () => {
  afterEach(async () => {
    await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
  });

  it('reports the Rust backend capabilities', () => {
    expect(rustBackendCapabilities).toMatchObject({
      backend: 'rust',
      supportsCancellation: false,
      supportsChecksum: ['sha256', 'sha512'],
      supportsDeterministic: true,
      supportsManifest: true,
      supportsProgress: true,
      supportsPreview: true,
      supportsStreaming: true
    });
    expect(rustBackendCapabilities.formats).toEqual(['zip', 'tar', 'tar.gz']);
  });

  it('writes readable ZIP, TAR, and TAR.GZ archives from mixed sources', async () => {
    const tempDirectory = await createTempDirectory();
    const sourcePath = join(tempDirectory, 'source.txt');

    await writeFile(sourcePath, 'from disk');

    for (const format of ['zip', 'tar', 'tar.gz'] as const) {
      const outputPath = join(tempDirectory, `mixed.${format}`);

      const result = await createArchiver()
        .format(format)
        .addText('from text', { name: 'text.txt' })
        .addBuffer(Buffer.from('from buffer'), { name: 'buffer.txt' })
        .addFile(sourcePath, { name: 'file.txt' })
        .deterministic()
        .output(outputPath);
      const archive = await readFile(outputPath);

      expect(result).toMatchObject({
        bytesRead: 29,
        entries: 3,
        format,
        outputPath
      });
      await expect(readArchiveTextEntries(archive, format)).resolves.toEqual({
        'buffer.txt': 'from buffer',
        'file.txt': 'from disk',
        'text.txt': 'from text'
      });
    }
  });

  it('returns a checksum matching the final Rust archive bytes', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'checksum.zip');

    const result = await createArchiver()
      .format('zip')
      .addText('checksum content', { name: 'content.txt' })
      .checksum('sha512')
      .output(outputPath);
    const archive = await readFile(outputPath);

    expect(result.checksum).toBe(createHash('sha512').update(archive).digest('hex'));
  });

  it('normalizes deterministic ZIP timestamps and permissions', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'deterministic.zip');

    await createArchiver()
      .format('zip')
      .addText('stable', { mode: 0o600, name: 'stable.txt' })
      .deterministic()
      .output(outputPath);

    const header = readFirstCentralDirectoryHeader(await readFile(outputPath));

    expect(header).toMatchObject({
      dosDate: 0x0021,
      dosTime: 0,
      name: 'stable.txt'
    });
    expect(header.mode).toBe(0o100600);
    expect(header.mode & 0o777).toBe(0o600);
  });

  it('stores regular-file UNIX mode bits and local DOS timestamps in ZIP output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'metadata.zip');
    const archiveDate = new Date('2026-01-02T03:04:06.000Z');

    await createArchiver()
      .format('zip')
      .addText('metadata', { mode: 0o755, modifiedAt: archiveDate, name: 'metadata.txt' })
      .output(outputPath);

    const header = readFirstCentralDirectoryHeader(await readFile(outputPath));

    expect(header.mode).toBe(0o100755);
    expect(readDosDateTime(header)).toEqual({
      day: archiveDate.getDate(),
      hour: archiveDate.getHours(),
      minute: archiveDate.getMinutes(),
      month: archiveDate.getMonth() + 1,
      second: Math.floor(archiveDate.getSeconds() / 2) * 2,
      year: archiveDate.getFullYear()
    });
  });

  it('returns readable streams for every Rust-backed format', async () => {
    for (const format of ['zip', 'tar', 'tar.gz'] as const) {
      const stream = await createArchiver()
        .format(format)
        .addText(`streamed ${format}`, { name: 'stream.txt' })
        .stream();
      const archive = await collectStream(stream);

      await expect(readArchiveTextEntries(archive, format)).resolves.toEqual({
        'stream.txt': `streamed ${format}`
      });
    }
  });

  it('cleans up temporary files after Rust stream output is consumed', async () => {
    const stream = await createArchiver()
      .format('tar')
      .addText('cleanup', { name: 'cleanup.txt' })
      .stream();
    const tempDirectory = dirname(String((stream as { readonly path?: string }).path));

    expect(tempDirectory).toContain('archiver-rs-stream-');

    await collectStream(stream);
    await expectPathRemoved(tempDirectory);
  });

  it('cleans up temporary files when a Rust stream is aborted after creation', async () => {
    const controller = new AbortController();
    const stream = await createArchiver()
      .format('tar')
      .addText('abort', { name: 'abort.txt' })
      .stream({ signal: controller.signal });
    const tempDirectory = dirname(String((stream as { readonly path?: string }).path));

    controller.abort(new Error('stop stream'));

    await expect(collectStream(stream)).rejects.toThrow();
    await expectPathRemoved(tempDirectory);
  });
});

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'archiver-rs-'));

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

async function expectPathRemoved(path: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await stat(path);
    } catch {
      return;
    }

    await setTimeout(10);
  }

  await expect(stat(path)).rejects.toThrow();
}

async function readArchiveTextEntries(archive: Buffer, format: 'zip' | 'tar' | 'tar.gz'): Promise<Record<string, string>> {
  if (format === 'zip') {
    return readZipTextEntries(archive);
  }

  return readTarTextEntries(format === 'tar.gz' ? gunzipSync(archive) : archive);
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

async function readZipTextEntries(archive: Buffer): Promise<Record<string, string>> {
  const centralDirectory = readCentralDirectory(archive);
  const entries: Record<string, string> = {};

  for (const record of centralDirectory) {
    const localHeaderOffset = record.localHeaderOffset;
    const localNameLength = archive.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = archive.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressedData = archive.subarray(dataStart, dataStart + record.compressedSize);
    const content = record.method === 8
      ? await inflateRawAsync(compressedData)
      : compressedData;

    entries[record.name] = content.toString('utf8');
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

function readTarTextEntries(archive: Buffer): Record<string, string> {
  const entries: Record<string, string> = {};
  let offset = 0;

  while (offset + 512 <= archive.byteLength) {
    const header = archive.subarray(offset, offset + 512);

    if (header.every((byte) => byte === 0)) {
      return entries;
    }

    const name = readNullTerminatedString(header.subarray(0, 100));
    const size = Number.parseInt(readNullTerminatedString(header.subarray(124, 136)).trim(), 8);
    const contentStart = offset + 512;
    const contentEnd = contentStart + size;

    entries[name] = archive.subarray(contentStart, contentEnd).toString('utf8');
    offset = contentEnd + paddingFor(size);
  }

  throw new Error('TAR archive ended without a zero block.');
}

function readNullTerminatedString(buffer: Buffer): string {
  const nullIndex = buffer.indexOf(0);
  const end = nullIndex === -1 ? buffer.byteLength : nullIndex;

  return buffer.subarray(0, end).toString('utf8');
}

function paddingFor(size: number): number {
  const remainder = size % 512;
  return remainder === 0 ? 0 : 512 - remainder;
}

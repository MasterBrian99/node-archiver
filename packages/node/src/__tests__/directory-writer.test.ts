import { gunzip } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createArchiver } from '../index.js';

const gunzipAsync = promisify(gunzip);
const tempDirectories: string[] = [];

describe('Node directory expansion', () => {
  afterEach(async () => {
    await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
  });

  it('expands directory sources during preview with filters, prefixes, and deterministic metadata', async () => {
    const fixture = await createDirectoryFixture();

    const plan = await createArchiver()
      .format('tar')
      .addDirectory(fixture, {
        exclude: ['nested/source-excluded.txt'],
        include: ['**/*.txt'],
        name: 'bundle',
        prefix: 'pkg'
      })
      .exclude('pkg/bundle/builder-excluded.txt')
      .deterministic()
      .preview();

    expect(plan.entries.map((entry) => entry.archivePath)).toEqual([
      'pkg/bundle/a.txt',
      'pkg/bundle/nested/c.txt'
    ]);
    expect(plan.entries.map((entry) => entry.sourceKind)).toEqual(['file', 'file']);
    expect(plan.entries.map((entry) => entry.size)).toEqual([5, 6]);
    expect(plan.entries.map((entry) => entry.mode)).toEqual([0o644, 0o644]);
    expect(plan.entries.map((entry) => entry.modifiedAt?.toISOString())).toEqual([
      new Date(0).toISOString(),
      new Date(0).toISOString()
    ]);
    expect(plan.totalBytes).toBe(11);
  });

  it('writes expanded directories to TAR output', async () => {
    const fixture = await createDirectoryFixture();
    const outputPath = join(await createTempDirectory(), 'directory.tar');

    await createArchiver()
      .format('tar')
      .addDirectory(fixture, {
        exclude: ['nested/source-excluded.txt'],
        include: ['**/*.txt'],
        name: 'bundle',
        prefix: 'pkg'
      })
      .exclude('pkg/bundle/builder-excluded.txt')
      .deterministic()
      .output(outputPath);

    expect(readTarEntries(await readFile(outputPath))).toEqual([
      { content: 'alpha', name: 'pkg/bundle/a.txt' },
      { content: 'nested', name: 'pkg/bundle/nested/c.txt' }
    ]);
  });

  it('writes expanded directories to TAR.GZ output', async () => {
    const fixture = await createDirectoryFixture();
    const outputPath = join(await createTempDirectory(), 'directory.tar.gz');

    await createArchiver()
      .format('tar.gz')
      .addDirectory(fixture, { include: ['**/*.txt'], name: 'src' })
      .exclude('src/builder-excluded.txt')
      .exclude('src/nested/source-excluded.txt')
      .deterministic()
      .output(outputPath);

    expect(readTarEntries(await gunzipAsync(await readFile(outputPath)))).toEqual([
      { content: 'alpha', name: 'src/a.txt' },
      { content: 'nested', name: 'src/nested/c.txt' }
    ]);
  });

  it('writes expanded directories to ZIP output', async () => {
    const fixture = await createDirectoryFixture();
    const outputPath = join(await createTempDirectory(), 'directory.zip');

    await createArchiver()
      .format('zip', { compression: 'store' })
      .addDirectory(fixture, { exclude: ['nested/source-excluded.txt'], include: ['**/*.txt'], name: 'src' })
      .exclude('src/builder-excluded.txt')
      .deterministic()
      .output(outputPath);

    expect(readStoredZipEntries(await readFile(outputPath))).toEqual([
      { content: 'alpha', name: 'src/a.txt' },
      { content: 'nested', name: 'src/nested/c.txt' }
    ]);
  });
});

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'archiver-node-'));

  tempDirectories.push(directory);
  return directory;
}

async function createDirectoryFixture(): Promise<string> {
  const root = join(await createTempDirectory(), 'input');
  const nested = join(root, 'nested');

  await mkdir(nested, { recursive: true });
  await writeFile(join(root, 'a.txt'), 'alpha');
  await writeFile(join(root, 'builder-excluded.txt'), 'remove');
  await writeFile(join(root, 'ignored.md'), 'ignored');
  await writeFile(join(nested, 'c.txt'), 'nested');
  await writeFile(join(nested, 'source-excluded.txt'), 'remove');

  return root;
}

interface ParsedEntry {
  readonly name: string;
  readonly content: string;
}

function readTarEntries(archive: Buffer): ParsedEntry[] {
  const entries: ParsedEntry[] = [];
  let offset = 0;

  while (offset + 512 <= archive.byteLength) {
    const header = archive.subarray(offset, offset + 512);

    if (header.every((byte) => byte === 0)) {
      break;
    }

    const name = readNullTerminatedString(header.subarray(0, 100));
    const prefix = readNullTerminatedString(header.subarray(345, 500));
    const size = Number.parseInt(readNullTerminatedString(header.subarray(124, 136)).trim(), 8);
    const contentStart = offset + 512;
    const contentEnd = contentStart + size;

    entries.push({
      content: archive.subarray(contentStart, contentEnd).toString('utf8'),
      name: prefix.length === 0 ? name : `${prefix}/${name}`
    });

    offset = contentEnd + paddingFor(size);
  }

  return entries;
}

function readStoredZipEntries(archive: Buffer): ParsedEntry[] {
  const entries: ParsedEntry[] = [];
  const endOffset = findEndOfCentralDirectory(archive);
  const entryCount = archive.readUInt16LE(endOffset + 10);
  const centralDirectoryOffset = archive.readUInt32LE(endOffset + 16);
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory header.');
    }

    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localHeaderOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const localNameLength = archive.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = archive.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;

    if (method !== 0) {
      throw new Error('Expected stored ZIP entry.');
    }

    entries.push({
      content: archive.subarray(dataStart, dataStart + compressedSize).toString('utf8'),
      name
    });

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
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

function findEndOfCentralDirectory(archive: Buffer): number {
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      return offset;
    }
  }

  throw new Error('ZIP archive is missing an end of central directory record.');
}

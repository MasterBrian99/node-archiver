import { gunzipSync } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoreArchiveBuilder, type ArchiveBackend, type ArchiveFormat } from '@abcd/archiver-core';
import { createNodeBackend } from '@abcd/archiver-node';
import { createRustBackend } from '@abcd/archiver-rs';
import { afterEach, describe, expect, it } from 'vitest';

const formats = ['zip', 'tar', 'tar.gz'] as const satisfies readonly ArchiveFormat[];
const backends: readonly { readonly name: string; readonly createBackend: () => ArchiveBackend }[] = [
  { createBackend: createNodeBackend, name: 'node' },
  { createBackend: createRustBackend, name: 'rust' }
];
const tempDirectories: string[] = [];

describe('archive smoke test for real files and folders', () => {
  afterEach(async () => {
    await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
  });

  for (const backend of backends) {
    for (const format of formats) {
      it(`writes ${format} with file and directory sources using the ${backend.name} backend`, async () => {
        const tempDirectory = await createTempDirectory();
        const inputDirectory = join(tempDirectory, 'input');
        const nestedDirectory = join(inputDirectory, 'nested');
        const sourceFile = join(tempDirectory, 'standalone.txt');
        const outputPath = join(tempDirectory, `smoke.${format}`);

        await mkdir(nestedDirectory, { recursive: true });
        await writeFile(sourceFile, 'standalone smoke');
        await writeFile(join(inputDirectory, 'root.txt'), 'directory root');
        await writeFile(join(nestedDirectory, 'nested.txt'), 'directory nested');

        const result = await new CoreArchiveBuilder(backend.createBackend())
          .format(format)
          .addFile(sourceFile, { name: 'standalone.txt' })
          .addDirectory(inputDirectory, { name: 'folder', prefix: 'bundle' })
          .deterministic()
          .output(outputPath);

        const archive = await readFile(outputPath);
        const names = readArchiveEntryNames(archive, format).sort();

        expect(result).toMatchObject({
          entries: 3,
          format,
          outputPath
        });
        expect(result.bytesRead).toBe('standalone smokedirectory rootdirectory nested'.length);
        expect(result.bytesWritten).toBe(archive.byteLength);
        expect(archive.byteLength).toBeGreaterThan(0);
        expect(names).toEqual([
          'bundle/folder/nested/nested.txt',
          'bundle/folder/root.txt',
          'standalone.txt'
        ]);
      });
    }
  }
});

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'archiver-smoke-'));

  tempDirectories.push(directory);
  return directory;
}

function readArchiveEntryNames(archive: Buffer, format: ArchiveFormat): string[] {
  if (format === 'zip') {
    return readZipEntryNames(archive);
  }

  return readTarEntryNames(format === 'tar.gz' ? gunzipSync(archive) : archive);
}

function readZipEntryNames(archive: Buffer): string[] {
  const endOffset = findEndOfCentralDirectory(archive);
  const entryCount = archive.readUInt16LE(endOffset + 10);
  const centralDirectoryOffset = archive.readUInt32LE(endOffset + 16);
  const names: string[] = [];
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory header.');
    }

    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);

    names.push(archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return names;
}

function findEndOfCentralDirectory(archive: Buffer): number {
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      return offset;
    }
  }

  throw new Error('ZIP archive has no end of central directory record.');
}

function readTarEntryNames(archive: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;

  while (offset + 512 <= archive.byteLength) {
    const header = archive.subarray(offset, offset + 512);

    if (header.every((byte) => byte === 0)) {
      return names;
    }

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const size = readTarOctal(header, 124, 12);

    names.push(prefix.length > 0 ? `${prefix}/${name}` : name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }

  throw new Error('TAR archive ended without a zero block.');
}

function readTarString(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);

  return field.subarray(0, end === -1 ? field.byteLength : end).toString('utf8');
}

function readTarOctal(header: Buffer, start: number, length: number): number {
  const raw = readTarString(header, start, length).trim();

  return raw.length === 0 ? 0 : Number.parseInt(raw, 8);
}

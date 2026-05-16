import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createArchiver } from '../index.js';

const tempDirectories: string[] = [];

describe('Node TAR writer', () => {
  afterEach(async () => {
    await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
  });

  it('writes text entries to a valid TAR filesystem output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.tar');
    const progressEvents: string[] = [];

    const result = await createArchiver()
      .format('tar')
      .addText('hello', { modifiedAt: new Date(0), name: 'content.txt' })
      .onProgress((event) => progressEvents.push(event.phase))
      .output(outputPath);

    const archive = await readFile(outputPath);
    const entries = parseTar(archive);

    expect(entries).toEqual([
      {
        content: 'hello',
        mode: 0o644,
        name: 'content.txt',
        size: 5
      }
    ]);
    expect(result).toMatchObject({
      bytesRead: 5,
      bytesWritten: archive.byteLength,
      entries: 1,
      format: 'tar',
      outputPath
    });
    expect(progressEvents).toContain('writing');
    expect(progressEvents.at(-1)).toBe('complete');
  });

  it('returns a readable TAR stream', async () => {
    const stream = await createArchiver().format('tar').addText('streamed', { name: 'stream.txt' }).stream();
    const archive = await collectStream(stream);

    expect(parseTar(archive)).toEqual([
      {
        content: 'streamed',
        mode: 0o644,
        name: 'stream.txt',
        size: 8
      }
    ]);
  });

  it('streams file entries into TAR output', async () => {
    const tempDirectory = await createTempDirectory();
    const sourcePath = join(tempDirectory, 'source.txt');
    const outputPath = join(tempDirectory, 'files.tar');

    await writeFile(sourcePath, 'from disk');

    await createArchiver().format('tar').addFile(sourcePath, { mode: 0o644, name: 'nested/source.txt' }).output(outputPath);

    expect(parseTar(await readFile(outputPath))).toEqual([
      {
        content: 'from disk',
        mode: 0o644,
        name: 'nested/source.txt',
        size: 9
      }
    ]);
  });

  it('writes buffer entries to TAR output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'buffer.tar');

    await createArchiver()
      .format('tar')
      .addBuffer(Buffer.from('buffered'), { name: 'buffer.bin' })
      .output(outputPath);

    expect(parseTar(await readFile(outputPath))).toEqual([
      {
        content: 'buffered',
        mode: 0o644,
        name: 'buffer.bin',
        size: 8
      }
    ]);
  });

  it('does not overwrite existing output unless requested', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.tar');

    await writeFile(outputPath, 'existing');

    await expect(
      createArchiver().format('tar').addText('new', { name: 'new.txt' }).output(outputPath)
    ).rejects.toThrow();
    await expect(readFile(outputPath, 'utf8')).resolves.toBe('existing');

    await createArchiver().format('tar').addText('new', { name: 'new.txt' }).output(outputPath, { overwrite: true });

    expect(parseTar(await readFile(outputPath))[0]?.content).toBe('new');
  });

  it('honors an already-aborted signal before creating output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.tar');
    const controller = new AbortController();

    controller.abort();

    await expect(
      createArchiver().format('tar').addText('new', { name: 'new.txt' }).output(outputPath, { signal: controller.signal })
    ).rejects.toThrow();
    await expect(readFile(outputPath)).rejects.toThrow();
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

interface ParsedTarEntry {
  readonly name: string;
  readonly mode: number;
  readonly size: number;
  readonly content: string;
}

function parseTar(archive: Buffer): ParsedTarEntry[] {
  const entries: ParsedTarEntry[] = [];
  let offset = 0;

  while (offset + 512 <= archive.byteLength) {
    const header = archive.subarray(offset, offset + 512);

    if (header.every((byte) => byte === 0)) {
      break;
    }

    const name = readNullTerminatedString(header.subarray(0, 100));
    const prefix = readNullTerminatedString(header.subarray(345, 500));
    const fullName = prefix.length === 0 ? name : `${prefix}/${name}`;
    const mode = Number.parseInt(readNullTerminatedString(header.subarray(100, 108)).trim(), 8);
    const size = Number.parseInt(readNullTerminatedString(header.subarray(124, 136)).trim(), 8);
    const contentStart = offset + 512;
    const contentEnd = contentStart + size;

    entries.push({
      content: archive.subarray(contentStart, contentEnd).toString('utf8'),
      mode,
      name: fullName,
      size
    });

    offset = contentEnd + paddingFor(size);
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

import { createHash } from 'node:crypto';
import { gunzip } from 'node:zlib';
import { chmod, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createArchiver } from '../index.js';

const gunzipAsync = promisify(gunzip);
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

  it('normalizes TAR file source metadata in deterministic mode', async () => {
    const tempDirectory = await createTempDirectory();
    const sourcePath = join(tempDirectory, 'source.txt');
    const outputPath = join(tempDirectory, 'deterministic.tar');

    await writeFile(sourcePath, 'from disk');
    await chmod(sourcePath, 0o755);
    await utimes(sourcePath, new Date('2026-05-15T03:10:20.000Z'), new Date('2026-05-15T03:10:20.000Z'));

    await createArchiver().format('tar').addFile(sourcePath, { name: 'source.txt' }).deterministic().output(outputPath);

    expect(readFirstTarHeader(await readFile(outputPath))).toEqual({
      mode: 0o644,
      mtime: 0,
      name: 'source.txt',
      size: 9
    });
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

  it('writes a deterministic manifest entry to TAR output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'manifest.tar');

    const result = await createArchiver()
      .format('tar')
      .addText('hello', { name: 'content.txt' })
      .deterministic()
      .manifest({ path: 'meta/manifest.json' })
      .output(outputPath);
    const entries = parseTar(await readFile(outputPath));
    const manifestEntry = entries.find((entry) => entry.name === 'meta/manifest.json');

    expect(result).toMatchObject({
      entries: 2,
      manifestPath: 'meta/manifest.json'
    });
    expect(manifestEntry).toBeDefined();
    expect(JSON.parse(manifestEntry?.content ?? '')).toEqual({
      archive: {
        createdAt: new Date(0).toISOString(),
        deterministic: true,
        format: 'tar'
      },
      entries: [
        {
          mode: 0o644,
          modifiedAt: new Date(0).toISOString(),
          path: 'content.txt',
          size: 5
        }
      ]
    });
  });

  it('returns the requested checksum for TAR filesystem output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'checksum.tar');

    const result = await createArchiver()
      .format('tar')
      .addText('checksummed', { name: 'content.txt' })
      .checksum('sha256')
      .output(outputPath);
    const archive = await readFile(outputPath);

    expect(result.checksum).toBe(createHash('sha256').update(archive).digest('hex'));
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

  it('returns a gzip-compressed TAR stream for tar.gz', async () => {
    const stream = await createArchiver().format('tar.gz').addText('compressed', { name: 'content.txt' }).stream();
    const archive = await gunzipAsync(await collectStream(stream));

    expect(parseTar(archive)).toEqual([
      {
        content: 'compressed',
        mode: 0o644,
        name: 'content.txt',
        size: 10
      }
    ]);
  });

  it('writes gzip-compressed TAR filesystem output for tar.gz', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.tar.gz');

    const result = await createArchiver()
      .format('tar.gz', { compression: 'fast' })
      .addText('compressed file', { name: 'content.txt' })
      .output(outputPath);
    const archive = await gunzipAsync(await readFile(outputPath));

    expect(result.format).toBe('tar.gz');
    expect(parseTar(archive)).toEqual([
      {
        content: 'compressed file',
        mode: 0o644,
        name: 'content.txt',
        size: 15
      }
    ]);
  });

  it('emits progress events for TAR.GZ filesystem output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.tar.gz');
    const progressEvents: string[] = [];

    await createArchiver()
      .format('tar.gz')
      .addText('compressed file', { name: 'content.txt' })
      .output(outputPath, { onProgress: (event) => progressEvents.push(event.phase) });

    expect(progressEvents).toContain('writing');
    expect(progressEvents.at(-1)).toBe('complete');
  });

  it('honors an already-aborted signal before creating TAR.GZ output', async () => {
    const tempDirectory = await createTempDirectory();
    const outputPath = join(tempDirectory, 'archive.tar.gz');
    const controller = new AbortController();

    controller.abort();

    await expect(
      createArchiver()
        .format('tar.gz')
        .addText('new', { name: 'new.txt' })
        .output(outputPath, { signal: controller.signal })
    ).rejects.toThrow();
    await expect(readFile(outputPath)).rejects.toThrow();
  });

  it('rejects TAR.GZ streams when aborted during writing', async () => {
    const tempDirectory = await createTempDirectory();
    const sourcePath = join(tempDirectory, 'large.txt');
    const controller = new AbortController();
    const abortReason = new Error('stop archiving');

    await writeFile(sourcePath, Buffer.alloc(1024 * 1024, 'a'));

    const stream = await createArchiver()
      .format('tar.gz')
      .addFile(sourcePath, { name: 'large.txt' })
      .stream({
        onProgress: (event) => {
          if (event.phase === 'writing' && event.bytesWritten > 0 && !controller.signal.aborted) {
            controller.abort(abortReason);
          }
        },
        signal: controller.signal
      });

    await expect(collectStream(stream)).rejects.toThrow(/aborted|stop archiving/i);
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

interface ParsedTarHeader {
  readonly name: string;
  readonly mode: number;
  readonly mtime: number;
  readonly size: number;
}

function readFirstTarHeader(archive: Buffer): ParsedTarHeader {
  if (archive.byteLength < 512) {
    throw new Error('TAR archive is missing its first header.');
  }

  const header = archive.subarray(0, 512);
  const name = readNullTerminatedString(header.subarray(0, 100));
  const prefix = readNullTerminatedString(header.subarray(345, 500));

  return {
    mode: Number.parseInt(readNullTerminatedString(header.subarray(100, 108)).trim(), 8),
    mtime: Number.parseInt(readNullTerminatedString(header.subarray(136, 148)).trim(), 8),
    name: prefix.length === 0 ? name : `${prefix}/${name}`,
    size: Number.parseInt(readNullTerminatedString(header.subarray(124, 136)).trim(), 8)
  };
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

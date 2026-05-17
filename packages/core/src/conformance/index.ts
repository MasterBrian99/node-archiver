import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ArchiveBuilder, ArchiveFormat, ArchiveProgressEvent } from '../types.js';
import { ArchiveValidationError } from '../validation.js';

export interface ConformanceBackendFactory {
  readonly name: string;
  readonly createArchiver: () => ArchiveBuilder;
  readonly supportsCancellation?: boolean | undefined;
  readonly writableFormats?: readonly ArchiveFormat[];
}

const V1_ARCHIVE_FORMATS = ['zip', 'tar', 'tar.gz'] as const satisfies readonly ArchiveFormat[];

export function defineArchiveApiConformance(factory: ConformanceBackendFactory): void {
  describe(`${factory.name} archive API conformance`, () => {
    it('builds a deterministic preview plan from builder calls', async () => {
      const plan = await factory
        .createArchiver()
        .format('zip')
        .addText('hello', { name: 'b.txt' })
        .addText('world', { name: 'a.txt' })
        .deterministic()
        .preview('release-{version}.zip', { variables: { version: '1.0.0' } });

      expect(plan.outputPath).toBe('release-1.0.0.zip');
      expect(plan.entries.map((entry) => entry.archivePath)).toEqual(['a.txt', 'b.txt']);
      expect(plan.entries.map((entry) => entry.mode)).toEqual([0o644, 0o644]);
      expect(plan.entries.map((entry) => entry.modifiedAt?.toISOString())).toEqual([
        new Date(0).toISOString(),
        new Date(0).toISOString()
      ]);
    });

    it('rejects unsafe archive paths before execution', async () => {
      expect(() => factory.createArchiver().addText('bad', { name: '../bad.txt' })).toThrow(ArchiveValidationError);
      expect(() => factory.createArchiver().addText('bad', { name: '/bad.txt' })).toThrow(ArchiveValidationError);
    });

    it('rejects duplicate archive entry paths', async () => {
      await expect(
        factory
          .createArchiver()
          .addText('one', { name: 'same.txt' })
          .addText('two', { name: 'same.txt' })
          .preview()
      ).rejects.toThrow(ArchiveValidationError);
    });

    it('expands directory sources consistently during preview', async () => {
      const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
      const sourceDirectory = join(tempDirectory, 'input');
      const nestedDirectory = join(sourceDirectory, 'nested');

      try {
        await mkdir(nestedDirectory, { recursive: true });
        await writeFile(join(sourceDirectory, 'a.txt'), 'alpha');
        await writeFile(join(sourceDirectory, 'drop.txt'), 'drop');
        await writeFile(join(sourceDirectory, 'ignored.md'), 'ignored');
        await writeFile(join(nestedDirectory, 'c.txt'), 'nested');

        const plan = await factory
          .createArchiver()
          .format('zip')
          .addDirectory(sourceDirectory, {
            exclude: ['drop.txt'],
            include: ['**/*.txt'],
            name: 'bundle',
            prefix: 'pkg'
          })
          .deterministic()
          .preview();

        expect(plan.entries.map((entry) => entry.archivePath)).toEqual([
          'pkg/bundle/a.txt',
          'pkg/bundle/nested/c.txt'
        ]);
        expect(plan.entries.map((entry) => entry.sourceKind)).toEqual(['file', 'file']);
        expect(plan.totalBytes).toBe(11);
      } finally {
        await rm(tempDirectory, { force: true, recursive: true });
      }
    });

    it('rejects duplicate archive paths introduced by directory expansion', async () => {
      const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
      const sourceDirectory = join(tempDirectory, 'input');

      try {
        await mkdir(sourceDirectory, { recursive: true });
        await writeFile(join(sourceDirectory, 'same.txt'), 'from directory');

        await expect(
          factory
            .createArchiver()
            .addDirectory(sourceDirectory, { name: 'bundle' })
            .addText('from text', { name: 'bundle/same.txt' })
            .preview()
        ).rejects.toThrow(ArchiveValidationError);
      } finally {
        await rm(tempDirectory, { force: true, recursive: true });
      }
    });

    for (const format of V1_ARCHIVE_FORMATS) {
      describe(`${format} format conformance`, () => {
        it(`builds a ${format} preview plan`, async () => {
          const plan = await factory
            .createArchiver()
            .format(format)
            .addText('hello', { name: 'content.txt' })
            .preview(`archive.${format}`);

          expect(plan.format).toBe(format);
          expect(plan.outputPath).toBe(`archive.${format}`);
          expect(plan.entries).toHaveLength(1);
          expect(plan.entries[0]).toMatchObject({
            archivePath: 'content.txt',
            size: 5,
            sourceKind: 'text'
          });
        });

        if (factory.writableFormats?.includes(format) === true) {
          it(`writes a ${format} archive to a filesystem path`, async () => {
            const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
            const outputPath = join(tempDirectory, `archive.${format}`);

            try {
              const result = await factory
                .createArchiver()
                .format(format)
                .addText('hello', { name: 'content.txt' })
                .output(outputPath);

              const archive = await readFile(outputPath);

              expect(result).toMatchObject({
                entries: 1,
                format,
                outputPath
              });
              expect(result.bytesRead).toBe(5);
              expect(result.bytesWritten).toBe(archive.byteLength);
              expect(archive.byteLength).toBeGreaterThan(0);
            } finally {
              await rm(tempDirectory, { force: true, recursive: true });
            }
          });

          it(`does not overwrite an existing ${format} archive unless requested`, async () => {
            const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
            const outputPath = join(tempDirectory, `archive.${format}`);

            try {
              await writeFile(outputPath, 'existing');

              await expect(
                factory
                  .createArchiver()
                  .format(format)
                  .addText('replacement', { name: 'content.txt' })
                  .output(outputPath)
              ).rejects.toThrow();
              await expect(readFile(outputPath, 'utf8')).resolves.toBe('existing');

              const result = await factory
                .createArchiver()
                .format(format)
                .addText('replacement', { name: 'content.txt' })
                .output(outputPath, { overwrite: true });

              const archive = await readFile(outputPath);

              expect(result).toMatchObject({
                entries: 1,
                format,
                outputPath
              });
              expect(result.bytesWritten).toBe(archive.byteLength);
              expect(archive.toString('utf8')).not.toBe('existing');
            } finally {
              await rm(tempDirectory, { force: true, recursive: true });
            }
          });

          it(`honors an already-aborted signal before creating a ${format} archive`, async () => {
            const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
            const outputPath = join(tempDirectory, `aborted.${format}`);
            const controller = new AbortController();

            try {
              controller.abort();

              await expect(
                factory
                  .createArchiver()
                  .format(format)
                  .addText('aborted', { name: 'content.txt' })
                  .output(outputPath, { signal: controller.signal })
              ).rejects.toThrow();
              await expect(readFile(outputPath)).rejects.toThrow();
            } finally {
              await rm(tempDirectory, { force: true, recursive: true });
            }
          });

          it(`emits ordered progress counters for ${format} filesystem output`, async () => {
            const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
            const outputPath = join(tempDirectory, `progress.${format}`);
            const progressEvents: ArchiveProgressEvent[] = [];

            try {
              const result = await factory
                .createArchiver()
                .format(format)
                .addText('one', { name: 'one.txt' })
                .addText('two', { name: 'two.txt' })
                .output(outputPath, { onProgress: (event) => progressEvents.push(event) });

              expect(progressEvents[0]?.phase).toBe('writing');
              expect(progressEvents.at(-1)).toMatchObject({
                entriesProcessed: result.entries,
                phase: 'complete',
                totalEntries: result.entries
              });
              expect(progressEvents.some((event) => event.currentEntry === 'one.txt')).toBe(true);
              expect(progressEvents.some((event) => event.currentEntry === 'two.txt')).toBe(true);

              let previousEntriesProcessed = 0;
              let previousBytesRead = 0;
              let previousBytesWritten = 0;

              for (const event of progressEvents) {
                expect(event.totalEntries).toBe(result.entries);
                expect(event.entriesProcessed).toBeGreaterThanOrEqual(previousEntriesProcessed);
                expect(event.bytesRead).toBeGreaterThanOrEqual(previousBytesRead);
                expect(event.bytesWritten).toBeGreaterThanOrEqual(previousBytesWritten);
                previousEntriesProcessed = event.entriesProcessed;
                previousBytesRead = event.bytesRead;
                previousBytesWritten = event.bytesWritten;
              }
            } finally {
              await rm(tempDirectory, { force: true, recursive: true });
            }
          });

          it(`writes a ${format} archive from a large file source`, async () => {
            const tempDirectory = await mkdtemp(join(tmpdir(), 'archiver-conformance-'));
            const sourcePath = join(tempDirectory, 'large.bin');
            const outputPath = join(tempDirectory, `large-file.${format}`);
            const sourceData = Buffer.alloc(20_000, 7);

            try {
              await writeFile(sourcePath, sourceData);

              const result = await factory
                .createArchiver()
                .format(format)
                .addFile(sourcePath, { name: 'large.bin' })
                .output(outputPath);

              const archive = await readFile(outputPath);

              expect(result).toMatchObject({
                entries: 1,
                format,
                outputPath
              });
              expect(result.bytesRead).toBe(sourceData.byteLength);
              expect(result.bytesWritten).toBe(archive.byteLength);

              if (format === 'tar' || format === 'tar.gz') {
                expect(readTarEntryNames(archive, format)).toEqual(['large.bin']);
              }
            } finally {
              await rm(tempDirectory, { force: true, recursive: true });
            }
          });

          it(`returns a readable ${format} archive stream`, async () => {
            const stream = await factory
              .createArchiver()
              .format(format)
              .addText('hello', { name: 'content.txt' })
              .stream();

            const archive = await collectStream(stream);

            expect(archive.byteLength).toBeGreaterThan(0);
          });
        } else {
          it.todo(`writes a ${format} archive to a filesystem path`);
          it.todo(`returns a readable ${format} archive stream`);
        }
      });
    }
  });
}

async function collectStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }

  return Buffer.concat(chunks);
}

function readTarEntryNames(archive: Buffer, format: ArchiveFormat): string[] {
  const tar = format === 'tar.gz' ? gunzipSync(archive) : archive;
  const names: string[] = [];
  let offset = 0;

  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512);

    if (header.every((byte) => byte === 0)) {
      return names;
    }

    expect(tarHeaderChecksum(header)).toBe(readTarOctal(header, 148, 8));

    const name = readTarString(header, 0, 100);
    const size = readTarOctal(header, 124, 12);

    names.push(name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }

  throw new Error('TAR archive ended without a zero block');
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

function tarHeaderChecksum(header: Buffer): number {
  let sum = 0;

  for (let index = 0; index < header.byteLength; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : header[index] ?? 0;
  }

  return sum;
}

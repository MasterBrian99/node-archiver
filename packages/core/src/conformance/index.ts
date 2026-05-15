import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ArchiveBuilder, ArchiveFormat } from '../types.js';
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
          it(`writes a ${format} archive to a filesystem path`, () => {
            throw new Error('not implemented');
          });
        } else {
          it.todo(`writes a ${format} archive to a filesystem path`);
          it.todo(`returns a readable ${format} archive stream`);
        }
      });
    }
  });
}

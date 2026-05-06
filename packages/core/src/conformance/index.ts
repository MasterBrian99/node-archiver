import { describe, expect, it } from 'vitest';
import type { ArchiveBuilder, ArchiveFormat } from '../types.js';
import { ArchiveValidationError } from '../validation.js';

export interface ConformanceBackendFactory {
  readonly name: string;
  readonly createArchiver: () => ArchiveBuilder;
  readonly supportsCancellation?: boolean | undefined;
  readonly writableFormats?: readonly ArchiveFormat[];
}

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
      expect(plan.entries.map((entry) => entry.archivePath)).toEqual(['b.txt', 'a.txt']);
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
  });
}

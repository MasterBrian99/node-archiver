import { describe, expect, it } from 'vitest';
import { createArchivePlan, normalizeArchivePath } from '../index.js';
import type { ArchiveSpec } from '../types.js';
import { ArchiveValidationError } from '../validation.js';

describe('archive path validation', () => {
  it('normalizes separators', () => {
    expect(normalizeArchivePath('folder\\file.txt')).toBe('folder/file.txt');
  });

  it.each(['', '/absolute.txt', 'C:\\absolute.txt', '../secret.txt', 'safe/../secret.txt', './file.txt'])(
    'rejects unsafe path %s',
    (path) => {
      expect(() => normalizeArchivePath(path)).toThrow(ArchiveValidationError);
    }
  );
});

describe('archive planning', () => {
  it('rejects duplicate archive entry names', () => {
    const spec: ArchiveSpec = {
      deterministic: false,
      exclude: [],
      format: 'zip',
      include: [],
      sources: [
        { archivePath: 'same.txt', encoding: 'utf8', kind: 'text', text: 'one' },
        { archivePath: 'same.txt', encoding: 'utf8', kind: 'text', text: 'two' }
      ]
    };

    expect(() => createArchivePlan(spec)).toThrow(ArchiveValidationError);
  });
});

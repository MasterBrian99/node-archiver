import { describe, expect, it } from 'vitest';
import type { ArchiveEntryPlan } from '../types.js';
import {
  ArchiveValidationError,
  assertNoDuplicateArchivePaths,
  joinArchivePath,
  normalizeArchivePath
} from '../validation.js';

describe('normalizeArchivePath', () => {
  it('normalizes separators', () => {
    expect(normalizeArchivePath('folder\\file.txt')).toBe('folder/file.txt');
  });

  it.each([
    ['', 'empty path'],
    ['/absolute.txt', 'absolute unix path'],
    ['C:\\absolute.txt', 'absolute windows path'],
    ['../secret.txt', 'traversal from root'],
    ['safe/../secret.txt', 'traversal from segment'],
    ['./file.txt', 'leading dot segment']
  ])('rejects unsafe path %s (%s)', (path) => {
    expect(() => normalizeArchivePath(path)).toThrow(ArchiveValidationError);
  });
});

describe('joinArchivePath', () => {
  it('joins a prefix and a name', () => {
    expect(joinArchivePath('pkg', 'bundle')).toBe('pkg/bundle');
  });

  it('returns the name when no prefix is given', () => {
    expect(joinArchivePath(undefined, 'bundle')).toBe('bundle');
  });
});

describe('assertNoDuplicateArchivePaths', () => {
  it('rejects duplicate archive entry names', () => {
    const duplicate: ArchiveEntryPlan = {
      archivePath: 'same.txt',
      sourceKind: 'text'
    };

    expect(() => assertNoDuplicateArchivePaths([duplicate, duplicate])).toThrow(ArchiveValidationError);
  });
});

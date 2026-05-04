import type { ArchiveEntryPlan } from './types.js';

export class ArchiveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveValidationError';
  }
}

const windowsAbsolutePathPattern = /^[A-Za-z]:[\\/]/;

export function normalizeArchivePath(input: string): string {
  const normalized = input.replace(/\\/g, '/').replace(/\/+/g, '/').trim();

  if (normalized.length === 0) {
    throw new ArchiveValidationError('Archive entry path must not be empty.');
  }

  if (normalized.startsWith('/') || normalized.startsWith('//') || windowsAbsolutePathPattern.test(input)) {
    throw new ArchiveValidationError(`Archive entry path must be relative: ${input}`);
  }

  const parts = normalized.split('/');

  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new ArchiveValidationError(`Archive entry path must not contain traversal segments: ${input}`);
  }

  return parts.join('/');
}

export function joinArchivePath(prefix: string | undefined, name: string): string {
  return normalizeArchivePath(prefix ? `${prefix}/${name}` : name);
}

export function assertNoDuplicateArchivePaths(entries: readonly ArchiveEntryPlan[]): void {
  const seen = new Set<string>();

  for (const entry of entries) {
    if (seen.has(entry.archivePath)) {
      throw new ArchiveValidationError(`Duplicate archive entry path: ${entry.archivePath}`);
    }

    seen.add(entry.archivePath);
  }
}

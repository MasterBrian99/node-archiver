import { stat } from 'node:fs/promises';
import type { ArchiveEntryPlan, ArchivePlan } from '@abcd/archiver-core';
import type { MaterializedArchiveEntry } from './types.js';
import { throwIfAborted } from './types.js';

const DEFAULT_FILE_MODE = 0o644;
const DETERMINISTIC_DATE = new Date(0);

export class UnsupportedArchiveEntryError extends Error {
  constructor(entry: ArchiveEntryPlan) {
    super(`Archive entry source kind ${entry.sourceKind} is not supported by the Node writer yet: ${entry.archivePath}`);
    this.name = 'UnsupportedArchiveEntryError';
  }
}

export async function materializeEntries(
  plan: ArchivePlan,
  signal: AbortSignal | undefined
): Promise<readonly MaterializedArchiveEntry[]> {
  const entries: MaterializedArchiveEntry[] = [];

  for (const entry of plan.entries) {
    throwIfAborted(signal);
    entries.push(await materializeEntry(plan, entry));
  }

  return entries;
}

async function materializeEntry(plan: ArchivePlan, entry: ArchiveEntryPlan): Promise<MaterializedArchiveEntry> {
  if (entry.sourceKind === 'directory') {
    throw new UnsupportedArchiveEntryError(entry);
  }

  if (entry.sourceKind === 'file') {
    return materializeFileEntry(plan, entry);
  }

  if (entry.sourceData === undefined) {
    throw new Error(`Archive entry is missing source data: ${entry.archivePath}`);
  }

  return {
    ...entry,
    mode: entry.mode ?? DEFAULT_FILE_MODE,
    modifiedAt: entry.modifiedAt ?? (plan.deterministic ? DETERMINISTIC_DATE : new Date()),
    size: entry.sourceData.byteLength
  };
}

async function materializeFileEntry(plan: ArchivePlan, entry: ArchiveEntryPlan): Promise<MaterializedArchiveEntry> {
  if (entry.sourcePath === undefined) {
    throw new Error(`Archive file entry is missing a source path: ${entry.archivePath}`);
  }

  const stats = await stat(entry.sourcePath);

  if (!stats.isFile()) {
    throw new Error(`Archive source is not a regular file: ${entry.sourcePath}`);
  }

  return {
    ...entry,
    mode: entry.mode ?? (plan.deterministic ? DEFAULT_FILE_MODE : stats.mode & 0o777),
    modifiedAt: entry.modifiedAt ?? (plan.deterministic ? DETERMINISTIC_DATE : stats.mtime),
    size: stats.size
  };
}

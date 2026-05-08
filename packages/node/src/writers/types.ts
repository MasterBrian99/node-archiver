import type { ArchiveEntryPlan, ArchiveProgressCallback } from '@abcd/archiver-core';

export interface MaterializedArchiveEntry extends ArchiveEntryPlan {
  readonly size: number;
  readonly mode: number;
  readonly modifiedAt: Date;
}

export interface ArchiveWriteStats {
  bytesRead: number;
  bytesWritten: number;
  entriesProcessed: number;
}

export interface ArchiveWriterOptions {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ArchiveProgressCallback | undefined;
  readonly stats: ArchiveWriteStats;
}

export class ArchiveAbortError extends Error {
  constructor() {
    super('Archive operation aborted.');
    this.name = 'ArchiveAbortError';
  }
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw signal.reason instanceof Error ? signal.reason : new ArchiveAbortError();
  }
}

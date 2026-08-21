import { createWriteStream } from 'node:fs';
import { createHash, type Hash } from 'node:crypto';
import { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  ArchiveBackend,
  ArchivePlan,
  ArchiveResult,
  BackendCapabilities,
  OutputOptions,
  StreamOptions
} from '@abcd/archiver-core';
import { materializeEntries } from './writers/prepare.js';
import { createTarStream } from './writers/tar.js';
import { createTarGzipStream } from './writers/tar-gzip.js';
import { createZipStream } from './writers/zip.js';
import type { ArchiveWriteStats, MaterializedArchiveEntry } from './writers/types.js';
import { throwIfAborted } from './writers/types.js';

export const nodeBackendCapabilities: BackendCapabilities = {
  backend: 'node',
  formats: ['zip', 'tar', 'tar.gz'],
  supportsCancellation: true,
  supportsChecksum: ['sha256', 'sha512'],
  supportsDeterministic: true,
  supportsManifest: true,
  supportsPreview: true,
  supportsProgress: true,
  supportsStreaming: true
};

export class UnsupportedArchiveExecutionError extends Error {
  constructor(format: string) {
    super(`Archive writing for ${format} is not implemented in @abcd/archiver-node yet.`);
    this.name = 'UnsupportedArchiveExecutionError';
  }
}

export function createNodeBackend(): ArchiveBackend {
  return {
    capabilities: nodeBackendCapabilities,
    execute: async (plan: ArchivePlan, options?: OutputOptions): Promise<ArchiveResult> => {
      return executeArchive(plan, options);
    },
    stream: async (plan: ArchivePlan, options?: StreamOptions): Promise<Readable> => {
      return createArchiveReadable(plan, options);
    }
  };
}

async function executeArchive(plan: ArchivePlan, options: OutputOptions = {}): Promise<ArchiveResult> {
  if (plan.outputPath === undefined) {
    throw new Error('Archive output path is required for filesystem output.');
  }

  const startTime = Date.now();
  const stats = createStats();
  const entries = await materializeEntries(plan, options.signal);
  const archiveStream = createArchiveReadableFromEntries(plan, entries, options, stats);
  const checksum = plan.checksum === undefined ? undefined : createHash(plan.checksum);
  const byteCounter = createByteCounter(checksum);
  const outputStream = createWriteStream(plan.outputPath, {
    flags: options.overwrite === true ? 'w' : 'wx'
  });

  throwIfAborted(options.signal);

  await pipeline(archiveStream, byteCounter, outputStream, { signal: options.signal });

  return {
    checksum: checksum?.digest('hex'),
    durationMs: Date.now() - startTime,
    entries: entries.length,
    bytesRead: stats.bytesRead,
    bytesWritten: byteCounter.bytesWritten,
    format: plan.format,
    manifestPath: plan.manifest?.enabled === true ? plan.manifest.path : undefined,
    outputPath: plan.outputPath
  };
}

async function createArchiveReadable(plan: ArchivePlan, options: StreamOptions = {}): Promise<Readable> {
  const stats = createStats();
  const entries = await materializeEntries(plan, options.signal);

  return createArchiveReadableFromEntries(plan, entries, options, stats);
}

function createArchiveReadableFromEntries(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: StreamOptions,
  stats: ArchiveWriteStats
): Readable {
  throwIfAborted(options.signal);

  switch (plan.format) {
    case 'tar':
      return createTarStream(plan, entries, {
        onProgress: options.onProgress,
        signal: options.signal,
        stats
      });
    case 'tar.gz':
      return createTarGzipStream(plan, entries, {
        onProgress: options.onProgress,
        signal: options.signal,
        stats
      });
    case 'zip':
      return createZipStream(plan, entries, {
        onProgress: options.onProgress,
        signal: options.signal,
        stats
      });
  }
}

function createStats(): ArchiveWriteStats {
  return {
    bytesRead: 0,
    bytesWritten: 0,
    entriesProcessed: 0
  };
}

function createByteCounter(checksum: Hash | undefined): Transform & { readonly bytesWritten: number } {
  let bytesWritten = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytesWritten += chunk.byteLength;
      checksum?.update(chunk);
      callback(null, chunk);
    }
  });

  return Object.defineProperty(counter, 'bytesWritten', {
    get: () => bytesWritten
  }) as Transform & { readonly bytesWritten: number };
}

import { createGzip, constants as zlibConstants } from 'node:zlib';
import type { ArchivePlan, CompressionLevel } from '@abcd/archiver-core';
import { createTarStream } from './tar.js';
import type { ArchiveWriterOptions, MaterializedArchiveEntry } from './types.js';

export function createTarGzipStream(
  plan: ArchivePlan,
  entries: readonly MaterializedArchiveEntry[],
  options: ArchiveWriterOptions
) {
  const gzip = createGzip({ level: gzipLevel(plan.compression) });
  const tarStream = createTarStream(plan, entries, options);

  tarStream.on('error', (error) => {
    gzip.destroy(error);
  });

  if (options.signal !== undefined) {
    options.signal.addEventListener(
      'abort',
      () => {
        tarStream.destroy(options.signal?.reason);
        gzip.destroy(options.signal?.reason);
      },
      { once: true }
    );
  }

  return tarStream.pipe(gzip);
}

function gzipLevel(level: CompressionLevel | undefined): number {
  if (typeof level === 'number') {
    return Math.max(zlibConstants.Z_NO_COMPRESSION, Math.min(zlibConstants.Z_BEST_COMPRESSION, Math.trunc(level)));
  }

  switch (level) {
    case 'store':
      return zlibConstants.Z_NO_COMPRESSION;
    case 'fastest':
      return zlibConstants.Z_BEST_SPEED;
    case 'fast':
      return 3;
    case 'balanced':
    case undefined:
      return zlibConstants.Z_DEFAULT_COMPRESSION;
    case 'best':
      return zlibConstants.Z_BEST_COMPRESSION;
  }
}

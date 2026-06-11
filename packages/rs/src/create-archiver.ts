import { CoreArchiveBuilder, type ArchiveBackend, type ArchiveBuilder } from '@abcd/archiver-core';
import { createRustBackend } from './executor.js';

export function createArchiver(backend: ArchiveBackend = createRustBackend()): ArchiveBuilder {
  return new CoreArchiveBuilder(backend);
}

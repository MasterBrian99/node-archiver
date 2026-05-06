import { CoreArchiveBuilder, type ArchiveBackend, type ArchiveBuilder } from '@abcd/archiver-core';
import { createNodeBackend } from './executor.js';

export function createArchiver(backend: ArchiveBackend = createNodeBackend()): ArchiveBuilder {
  return new CoreArchiveBuilder(backend);
}

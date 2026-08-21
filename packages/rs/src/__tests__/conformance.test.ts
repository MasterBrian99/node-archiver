import { defineArchiveApiConformance } from '@abcd/archiver-core/conformance';
import { createArchiver } from '../index.js';

defineArchiveApiConformance({
  createArchiver,
  name: '@abcd/archiver-rs',
  writableFormats: ['tar', 'tar.gz', 'zip']
});
